"""Hybrid post-quantum cryptography for Fundus Cloud (0.3.5). Nothing here touches the network.

Why hybrid: the asymmetric parts of Fundus Cloud (X25519, Ed25519) could be broken by a future quantum computer
("harvest now, decrypt later"). Every key exchange therefore combines X25519 with ML-KEM-768 (FIPS 203) and every
signature combines Ed25519 with ML-DSA-65 (FIPS 204). An attacker has to break both. Pattern as Signal PQXDH / X-Wing.
The symmetric parts (XChaCha20-Poly1305, 256-bit keys, HKDF-SHA256, Argon2id) are already quantum-safe.

- Keys: ML-KEM-768 and ML-DSA-65 key pairs are stored as their seeds (64 resp. 32 bytes, FIPS 203/204 seed format).
- Seal (hybrid KEM): ephemeral X25519 + ML-KEM encapsulation to the recipient; the two shared secrets are combined with
  HKDF-SHA256 over a transcript that binds the context, both public keys of the recipient and both ciphertexts; the
  payload (a 32-byte key) is wrapped with XChaCha20-Poly1305 (IETF AEAD), the context as associated data.
- Sign (dual): Ed25519 over the message and ML-DSA-65 over the message with a context string; a signature is valid only
  when BOTH verify.
- PQ binding: the new public keys are signed with the account's existing Ed25519 key, so contacts whose classic
  fingerprint was compared take them over without a new comparison.
- PQ secret storage: the PQ seeds are wrapped with a key derived from the X25519 secret key, so they are recoverable
  exactly when the classic keys are (password or recovery code) – no change to the recovery flow.
"""
from __future__ import annotations

import hashlib
import json
import secrets

import nacl.bindings as sb
from cryptography.hazmat.primitives.asymmetric import mldsa, mlkem
from cryptography.exceptions import InvalidSignature
from nacl.exceptions import BadSignatureError, CryptoError as NaclCryptoError
from nacl.public import PrivateKey
from nacl.secret import SecretBox
from nacl.signing import SigningKey, VerifyKey

from fundus.cloud_crypto import CryptoError, b64, hkdf, unb64, words

SEAL_VERSION = 2               # 1 = classic SealedBox (cloud_crypto.seal_key), 2 = hybrid X25519 + ML-KEM-768
SIG_ALG = "ed25519+mldsa65"
KEM_ALG = "x25519+mlkem768"
_SEAL_LABEL = b"fundus-hybrid-seal-v2\0"
_SIG_LABEL = b"fundus-hybrid-sig-v2"


def _canon(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def _lp(b: bytes) -> bytes:
    """Length-prefixed field for transcripts (no ambiguity between adjacent fields)."""
    return len(b).to_bytes(4, "big") + b


# ---------------------------------------------------------------- keys
def new_pq_keys() -> dict:
    """Fresh ML-KEM-768 and ML-DSA-65 key pairs: {kem_sk, kem_pk, dsa_seed, dsa_pk} (base64)."""
    kem = mlkem.MLKEM768PrivateKey.generate()
    dsa = mldsa.MLDSA65PrivateKey.generate()
    return {"kem_sk": b64(kem.private_bytes_raw()), "kem_pk": b64(kem.public_key().public_bytes_raw()),
            "dsa_seed": b64(dsa.private_bytes_raw()), "dsa_pk": b64(dsa.public_key().public_bytes_raw())}


def pq_public_from_secret(kem_sk: str, dsa_seed: str) -> dict:
    kem = mlkem.MLKEM768PrivateKey.from_seed_bytes(unb64(kem_sk))
    dsa = mldsa.MLDSA65PrivateKey.from_seed_bytes(unb64(dsa_seed))
    return {"kem_pk": b64(kem.public_key().public_bytes_raw()), "dsa_pk": b64(dsa.public_key().public_bytes_raw())}


def has_pq(d: dict | None) -> bool:
    return bool(d and d.get("kem_pk") and d.get("dsa_pk"))


def fingerprint2(box_pk: str, sign_pk: str, kem_pk: str, dsa_pk: str) -> str:
    """Six words over all four public keys (fingerprint version 2, compared by phone by new contacts)."""
    h = hashlib.sha256(b"fundus-cloud fingerprint v2\0" + b"".join(_lp(unb64(k)) for k in (box_pk, sign_pk, kem_pk, dsa_pk))).digest()
    w = words()
    return " ".join(w[b] for b in h[:6])


def _pq_wrap_key(box_sk: str) -> bytes:
    return hkdf(unb64(box_sk), b"fundus-cloud pq wrap v1")


def wrap_pq(ident: dict) -> str:
    """The PQ seeds encrypted with a key derived from the X25519 secret key (secretbox), base64."""
    blob = _canon({"kem_sk": ident["kem_sk"], "dsa_seed": ident["dsa_seed"]})
    return b64(bytes(SecretBox(_pq_wrap_key(ident["box_sk"])).encrypt(blob)))


def unwrap_pq(blob: str, box_sk: str) -> dict:
    """{kem_sk, kem_pk, dsa_seed, dsa_pk} from wrap_pq output."""
    try:
        d = json.loads(SecretBox(_pq_wrap_key(box_sk)).decrypt(unb64(blob)))
        return {**d, **pq_public_from_secret(d["kem_sk"], d["dsa_seed"])}
    except (NaclCryptoError, ValueError, KeyError) as e:
        raise CryptoError("quantensichere Schlüssel lassen sich nicht entschlüsseln") from e


def binding_payload(uid: str, box_pk: str, sign_pk: str, kem_pk: str, dsa_pk: str) -> bytes:
    return _canon({"t": "fundus-pq-binding-v1", "uid": uid, "box_pk": box_pk, "sign_pk": sign_pk, "kem_pk": kem_pk,
                   "dsa_pk": dsa_pk})


def make_binding(ident: dict, uid: str) -> str:
    """Ed25519 signature (existing classic key) over the four public keys and the uid; plus ML-DSA self-signature so the
    PQ key proves possession. Returned as JSON string {ed, ml}."""
    msg = binding_payload(uid, ident["box_pk"], ident["sign_pk"], ident["kem_pk"], ident["dsa_pk"])
    return json.dumps(sign(msg, ident, "binding"))


def verify_binding(uid: str, pub: dict) -> None:
    """Raise CryptoError unless pub['pq_binding'] is a valid dual signature by pub's sign_pk/dsa_pk over its four keys."""
    if not has_pq(pub) or not pub.get("pq_binding"):
        raise CryptoError("quantensichere Schlüssel fehlen oder sind nicht signiert")
    try:
        sig = json.loads(pub["pq_binding"])
    except (ValueError, TypeError) as e:
        raise CryptoError("Signatur der quantensicheren Schlüssel unlesbar") from e
    verify(binding_payload(uid, pub["box_pk"], pub["sign_pk"], pub["kem_pk"], pub["dsa_pk"]), sig, pub, "binding")


# ---------------------------------------------------------------- hybrid seal (KEM)
def seal(payload: bytes, recipient: dict, context: bytes) -> dict:
    """Seal a short secret (≤ 64 bytes, normally a 32-byte key) to recipient {box_pk, kem_pk}. context binds the use
    (e.g. b"team|<id>|<epoch>|<uid>"). Returns {v, alg, epk, ct, nonce, box} (base64)."""
    if len(payload) > 64:
        raise ValueError("seal: nur kurze Geheimnisse (Schlüssel)")
    rx = unb64(recipient["box_pk"])
    rk = unb64(recipient["kem_pk"])
    esk = PrivateKey.generate()
    epk = bytes(esk.public_key)
    x_ss = sb.crypto_scalarmult(bytes(esk), rx)
    k_ss, ct = mlkem.MLKEM768PublicKey.from_public_bytes(rk).encapsulate()
    key = _seal_key(x_ss, k_ss, context, epk, ct, rx, rk)
    nonce = secrets.token_bytes(24)
    box = sb.crypto_aead_xchacha20poly1305_ietf_encrypt(payload, _lp(_SEAL_LABEL) + _lp(context), nonce, key)
    return {"v": SEAL_VERSION, "alg": KEM_ALG, "epk": b64(epk), "ct": b64(ct), "nonce": b64(nonce), "box": b64(box)}


def _seal_key(x_ss, k_ss, context, epk, ct, rx, rk) -> bytes:
    if x_ss == b"\0" * 32:
        raise CryptoError("X25519: ungültiger öffentlicher Schlüssel")
    transcript = b"".join(_lp(p) for p in (_SEAL_LABEL, context, epk, ct, rx, rk))
    return hkdf(x_ss + k_ss, transcript, 32, salt=hashlib.sha256(_SEAL_LABEL).digest())


def open_sealed(sealed: dict, ident: dict, context: bytes) -> bytes:
    """Open a hybrid seal with the own identity (box_sk, kem_sk). Raises CryptoError on any mismatch."""
    try:
        if not isinstance(sealed, dict) or sealed.get("v") != SEAL_VERSION or sealed.get("alg") != KEM_ALG:
            raise CryptoError("unbekanntes oder herabgestuftes Siegel-Format")
        sk = PrivateKey(unb64(ident["box_sk"]))
        kem = mlkem.MLKEM768PrivateKey.from_seed_bytes(unb64(ident["kem_sk"]))
        epk, ct = unb64(sealed["epk"]), unb64(sealed["ct"])
        if len(epk) != 32 or len(ct) != 1088:
            raise CryptoError("Siegel beschädigt")
        x_ss = sb.crypto_scalarmult(bytes(sk), epk)
        k_ss = kem.decapsulate(ct)        # implicit rejection: wrong ct gives a random secret → AEAD fails below
        rx, rk = bytes(sk.public_key), kem.public_key().public_bytes_raw()
        key = _seal_key(x_ss, k_ss, context, epk, ct, rx, rk)
        return sb.crypto_aead_xchacha20poly1305_ietf_decrypt(unb64(sealed["box"]), _lp(_SEAL_LABEL) + _lp(context),
                                                              unb64(sealed["nonce"]), key)
    except CryptoError:
        raise
    except (NaclCryptoError, ValueError, KeyError, TypeError) as e:
        raise CryptoError("Siegel nicht für diesen Empfänger oder verändert") from e
    except Exception as e:                      # noqa: BLE001 – libsodium/OpenSSL raise various types
        raise CryptoError("Siegel ungültig") from e


# ---------------------------------------------------------------- dual signatures
def _ctx(context: str) -> bytes:
    c = (_SIG_LABEL.decode() + "|" + context).encode()
    if len(c) > 255:
        raise ValueError("Signatur-Kontext zu lang")
    return c


def sign(message: bytes, ident: dict, context: str) -> dict:
    """{alg, ed, ml}: Ed25519 over (context ‖ message), ML-DSA-65 over message with the FIPS 204 context string."""
    c = _ctx(context)
    ed = SigningKey(unb64(ident["sign_seed"])).sign(_lp(c) + message).signature
    ml = mldsa.MLDSA65PrivateKey.from_seed_bytes(unb64(ident["dsa_seed"])).sign(message, c)
    return {"alg": SIG_ALG, "ed": b64(ed), "ml": b64(ml)}


def verify(message: bytes, sig: dict, pub: dict, context: str) -> None:
    """Raise CryptoError unless BOTH signatures are valid for pub {sign_pk, dsa_pk}."""
    if not isinstance(sig, dict) or sig.get("alg") != SIG_ALG or not sig.get("ed") or not sig.get("ml"):
        raise CryptoError("Signatur unvollständig (beide Signaturen nötig)")
    if not pub.get("dsa_pk"):
        raise CryptoError("quantensicherer Schlüssel des Absenders fehlt")
    c = _ctx(context)
    try:
        VerifyKey(unb64(pub["sign_pk"])).verify(_lp(c) + message, unb64(sig["ed"]))
    except (BadSignatureError, ValueError) as e:
        raise CryptoError("klassische Signatur (Ed25519) ungültig") from e
    try:
        mldsa.MLDSA65PublicKey.from_public_bytes(unb64(pub["dsa_pk"])).verify(unb64(sig["ml"]), message, c)
    except (InvalidSignature, ValueError) as e:
        raise CryptoError("quantensichere Signatur (ML-DSA-65) ungültig") from e

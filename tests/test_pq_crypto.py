"""Hybrid post-quantum crypto (fundus.pq_crypto) and package format 2 (fundus.cloud_crypto) – no network."""
import hashlib
import json

import pytest

from fundus import cloud_crypto as cc
from fundus import pq_crypto as pq


def _ident(uid="U1"):
    return {**cc.new_identity(), "uid": uid}


def test_known_answer_key_derivation():
    """Regression vectors: the FIPS 203/204 seed → public key derivation of the installed OpenSSL stays stable."""
    from cryptography.hazmat.primitives.asymmetric import mldsa, mlkem
    k = mlkem.MLKEM768PrivateKey.from_seed_bytes(bytes(range(64)))
    d = mldsa.MLDSA65PrivateKey.from_seed_bytes(bytes(range(32)))
    assert len(k.public_key().public_bytes_raw()) == 1184 and len(d.public_key().public_bytes_raw()) == 1952
    assert hashlib.sha256(k.public_key().public_bytes_raw()).hexdigest() == \
        "0b7934c83125c788995e2ba6bd761e33046b3e40571be53e023309a29f398cc9"
    assert hashlib.sha256(d.public_key().public_bytes_raw()).hexdigest() == \
        "d666806e11cee19a7c989f7445f90dd419cf4d2d51db8c0fdb4c0f0a542238c9"


def test_seal_round_trip_and_wrong_recipient_or_context():
    a, b = _ident("A"), _ident("B")
    s = pq.seal(b"K" * 32, b, b"ctx")
    assert pq.open_sealed(s, b, b"ctx") == b"K" * 32
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(s, a, b"ctx")
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(s, b, b"other")


@pytest.mark.parametrize("part", ["epk", "ct", "box", "nonce"])
def test_seal_tampering_each_part(part):
    b = _ident("B")
    s = pq.seal(b"K" * 32, b, b"ctx")
    raw = bytearray(cc.unb64(s[part]))
    raw[len(raw) // 2] ^= 1
    with pytest.raises(cc.CryptoError):
        pq.open_sealed({**s, part: cc.b64(bytes(raw))}, b, b"ctx")


def test_seal_needs_both_secrets():
    """The key depends on X25519 AND ML-KEM: a recipient with the right X25519 key but another ML-KEM key fails."""
    b = _ident("B")
    s = pq.seal(b"K" * 32, b, b"ctx")
    other = {**b, **{k: v for k, v in pq.new_pq_keys().items() if k in ("kem_sk", "kem_pk")}}
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(s, other, b"ctx")
    other2 = {**cc.new_identity(pq=False), "kem_sk": b["kem_sk"], "kem_pk": b["kem_pk"]}
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(s, other2, b"ctx")


def test_seal_downgrade_version_refused():
    b = _ident("B")
    s = pq.seal(b"K" * 32, b, b"ctx")
    with pytest.raises(cc.CryptoError):
        pq.open_sealed({**s, "v": 1}, b, b"ctx")


def test_dual_signature_both_required():
    a, c = _ident("A"), _ident("C")
    sig = pq.sign(b"msg", a, "test")
    pq.verify(b"msg", sig, a, "test")
    with pytest.raises(cc.CryptoError):
        pq.verify(b"msg2", sig, a, "test")
    with pytest.raises(cc.CryptoError):
        pq.verify(b"msg", sig, a, "other-context")
    only_ed = {**sig, "ml": pq.sign(b"msg", c, "test")["ml"]}        # valid Ed25519, foreign ML-DSA
    with pytest.raises(cc.CryptoError, match="ML-DSA"):
        pq.verify(b"msg", only_ed, a, "test")
    only_ml = {**sig, "ed": pq.sign(b"msg", c, "test")["ed"]}        # valid ML-DSA, foreign Ed25519
    with pytest.raises(cc.CryptoError, match="Ed25519"):
        pq.verify(b"msg", only_ml, a, "test")
    with pytest.raises(cc.CryptoError):
        pq.verify(b"msg", {"alg": sig["alg"], "ed": sig["ed"]}, a, "test")


def test_binding_and_fingerprint_v2():
    a = _ident("U7")
    pub = {**cc.public_part(a), "uid": "U7", "pq_binding": pq.make_binding(a, "U7")}
    pq.verify_binding("U7", pub)
    with pytest.raises(cc.CryptoError):
        pq.verify_binding("U8", pub)                                       # bound to the uid
    swapped = {**pub, "kem_pk": pq.new_pq_keys()["kem_pk"]}               # someone swaps the ML-KEM key
    with pytest.raises(cc.CryptoError):
        pq.verify_binding("U7", swapped)
    assert len(a["fingerprint_pq"].split()) == 6 and a["fingerprint_pq"] != a["fingerprint"]


def test_pq_seeds_wrapped_under_password_key():
    """Format 2 (finding M3): the PQ seeds are wrapped under the password-derived wrap_key, uid bound as AD – the X25519
    secret key alone no longer opens them."""
    import secrets as _s
    a = _ident()
    wk = _s.token_bytes(32)
    blob = pq.wrap_pq_pw(a, wk, "U1")
    assert blob.startswith("v2:") and a["kem_sk"] not in blob
    back = pq.unwrap_pq_pw(blob, wk, "U1")
    assert back["kem_pk"] == a["kem_pk"] and back["dsa_pk"] == a["dsa_pk"] and "kem_sk_prev" not in back
    with pytest.raises(cc.CryptoError):
        pq.unwrap_pq_pw(blob, _s.token_bytes(32), "U1")                  # wrong password key
    with pytest.raises(cc.CryptoError):
        pq.unwrap_pq_pw(blob, wk, "U2")                                  # copied to another account
    with pytest.raises(cc.CryptoError):
        pq.unwrap_pq_pw(pq.legacy_wrap_pq(a), wk, "U1")                  # format 1 is not accepted as format 2
    # the format-1 key (HKDF of box_sk) does not open format 2
    with pytest.raises(cc.CryptoError):
        pq.unwrap_pq_pw(blob, pq._legacy_wrap_key(a["box_sk"]), "U1")
    # older ML-KEM secrets travel along, capped, never the current one; the blob stays within the rules' 1500 chars
    prev = [pq.new_pq_keys()["kem_sk"] for _ in range(6)]
    blob2 = pq.wrap_pq_pw({**a, "kem_sk_prev": [a["kem_sk"]] + prev}, wk, "U1")
    assert pq.unwrap_pq_pw(blob2, wk, "U1")["kem_sk_prev"] == prev[:pq.MAX_PREV_KEM] and len(blob2) <= 1500


def test_legacy_format1_still_readable():
    a = _ident()
    back = pq.legacy_unwrap_pq(pq.legacy_wrap_pq(a), a["box_sk"])
    assert back["kem_pk"] == a["kem_pk"] and back["dsa_pk"] == a["dsa_pk"]
    with pytest.raises(cc.CryptoError):
        pq.legacy_unwrap_pq(pq.legacy_wrap_pq(a), cc.new_identity(pq=False)["box_sk"])


def test_open_sealed_with_previous_kem_key():
    """After a rotation, a seal made to the old ML-KEM key opens with kem_sk_prev; without it, it does not."""
    b = _ident("B")
    sealed = pq.seal(b"k" * 32, b, b"ctx")
    rotated = {**cc.add_pq(b), "uid": "B"}
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(sealed, rotated, b"ctx")
    rotated["kem_sk_prev"] = [pq.new_pq_keys()["kem_sk"], b["kem_sk"]]
    assert pq.open_sealed(sealed, rotated, b"ctx") == b"k" * 32
    assert pq.open_sealed(pq.seal(b"n" * 32, rotated, b"ctx"), rotated, b"ctx") == b"n" * 32
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(sealed, rotated, b"other")                        # context still binds


def _pub(i):
    return {k: i[k] for k in ("uid", "box_pk", "sign_pk", "kem_pk", "dsa_pk") if k in i}


def test_package_format2_round_trip(tmp_path):
    a, b = _ident("A"), _ident("B")
    src = tmp_path / "p.zip"
    src.write_bytes(b"inhalt " * 30000)
    enc = cc.encrypt_file(src, tmp_path / "p.bin", {"package_id": "P1"}, a, {"B": _pub(b)})
    assert enc["header"]["format"] == 2 and (tmp_path / "p.bin").read_bytes().startswith(cc.MAGIC2)
    hdr = cc.decrypt_file(tmp_path / "p.bin", tmp_path / "out.zip", b, enc["sealed"]["B"], _pub(a))
    assert hdr["package_id"] == "P1" and (tmp_path / "out.zip").read_bytes() == src.read_bytes()


def test_package_format1_when_recipient_classic_and_downgrade_refused(tmp_path):
    a = _ident("A")
    old = {**cc.new_identity(pq=False), "uid": "O"}
    src = tmp_path / "p.zip"
    src.write_bytes(b"x" * 1000)
    enc = cc.encrypt_file(src, tmp_path / "p.bin", {"package_id": "P2"}, a, {"O": old["box_pk"]})
    assert enc["header"]["format"] == 1
    cc.decrypt_file(tmp_path / "p.bin", tmp_path / "o.zip", old, enc["sealed"]["O"], a["sign_pk"])   # old receiver: fine
    # a receiver that knows A has post-quantum keys refuses a classic-only package from A (downgrade)
    b = _ident("B")
    enc1 = cc.encrypt_file(src, tmp_path / "q.bin", {"package_id": "P3"}, {k: v for k, v in a.items()
                                                                        if k not in ("kem_sk", "dsa_seed")},
                           {"B": b["box_pk"]})
    assert enc1["header"]["format"] == 1
    with pytest.raises(cc.CryptoError, match="Herabstufung"):
        cc.decrypt_file(tmp_path / "q.bin", tmp_path / "q.zip", b, enc1["sealed"]["B"], _pub(a))
    assert not (tmp_path / "q.zip").exists()


def test_package_format2_tampered_header_or_magic(tmp_path):
    a, b = _ident("A"), _ident("B")
    src = tmp_path / "p.zip"
    src.write_bytes(b"y" * 5000)
    enc = cc.encrypt_file(src, tmp_path / "p.bin", {"package_id": "P4"}, a, {"B": _pub(b)})
    raw = (tmp_path / "p.bin").read_bytes()
    bad = raw.replace(b'"package_id":"P4"', b'"package_id":"P5"')
    (tmp_path / "bad.bin").write_bytes(bad)
    with pytest.raises(cc.CryptoError):
        cc.decrypt_file(tmp_path / "bad.bin", tmp_path / "o.zip", b, enc["sealed"]["B"], _pub(a))
    (tmp_path / "m.bin").write_bytes(cc.MAGIC + raw[len(cc.MAGIC2):])     # pretend format 1
    with pytest.raises(cc.CryptoError):
        cc.decrypt_file(tmp_path / "m.bin", tmp_path / "o.zip", b, enc["sealed"]["B"], _pub(a))
    # a seal for another package id does not open (context binds the package)
    s = json.loads(enc["sealed"]["B"])
    with pytest.raises(cc.CryptoError):
        pq.open_sealed(s, b, b"fundus-pkg-v2|P9|B")

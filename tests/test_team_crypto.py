"""Shared-project crypto (fundus.team_crypto): project keys per epoch, versions, metadata, heads – no network."""
import pytest

from fundus import cloud_crypto as cc
from fundus import team_crypto as tc


def _ident(uid):
    return {**cc.new_identity(), "uid": uid}


def _pub(i):
    return {k: i[k] for k in ("uid", "box_pk", "sign_pk", "kem_pk", "dsa_pk")}


def test_project_key_per_member_and_epoch():
    a, b, c = _ident("A"), _ident("B"), _ident("C")
    k = tc.new_project_key()
    sb = tc.seal_project_key(k, _pub(b), "T1", 1)
    assert tc.open_project_key(sb, b, "T1", 1) == k
    with pytest.raises(cc.CryptoError):
        tc.open_project_key(sb, c, "T1", 1)                 # not for C
    with pytest.raises(cc.CryptoError):
        tc.open_project_key(sb, b, "T1", 2)                 # bound to the epoch
    with pytest.raises(cc.CryptoError):
        tc.open_project_key(sb, b, "T2", 1)                 # bound to the team
    with pytest.raises(cc.CryptoError):
        tc.seal_project_key(k, {"uid": "O", "box_pk": a["box_pk"]}, "T1", 1)   # member without PQ keys


def test_version_round_trip(tmp_path):
    a = _ident("A")
    k = tc.new_project_key()
    src = tmp_path / "v.zip"
    src.write_bytes(b"folie " * 50000)
    hdr = tc.encrypt_version(src, tmp_path / "v.bin", k, a, team="T", gid="G", version=3, epoch=1, kind="slide")
    assert hdr["version"] == 3 and hdr["author_uid"] == "A"
    back = tc.decrypt_version(tmp_path / "v.bin", tmp_path / "o.zip", k, _pub(a), team="T", gid="G", version=3, epoch=1)
    assert back["sha256"] == hdr["sha256"] and (tmp_path / "o.zip").read_bytes() == src.read_bytes()


def test_version_wrong_key_tamper_non_author_and_replay(tmp_path):
    a, b = _ident("A"), _ident("B")
    k = tc.new_project_key()
    src = tmp_path / "v.zip"
    src.write_bytes(b"x" * 200000)
    tc.encrypt_version(src, tmp_path / "v.bin", k, a, team="T", gid="G", version=2, epoch=1, kind="slide")
    kw = dict(team="T", gid="G", version=2, epoch=1)
    with pytest.raises(cc.CryptoError):                      # wrong project key
        tc.decrypt_version(tmp_path / "v.bin", tmp_path / "o", tc.new_project_key(), _pub(a), **kw)
    with pytest.raises(cc.CryptoError):                      # signature of a non-author (B claims it)
        tc.decrypt_version(tmp_path / "v.bin", tmp_path / "o", k, _pub(b), **kw)
    raw = bytearray((tmp_path / "v.bin").read_bytes())
    raw[-100] ^= 1                                            # tampered ciphertext
    (tmp_path / "t.bin").write_bytes(bytes(raw))
    with pytest.raises(cc.CryptoError):
        tc.decrypt_version(tmp_path / "t.bin", tmp_path / "o", k, _pub(a), **kw)
    assert not (tmp_path / "o").exists()
    with pytest.raises(cc.CryptoError):                      # replay as another version / gid
        tc.decrypt_version(tmp_path / "v.bin", tmp_path / "o", k, _pub(a), team="T", gid="G", version=3, epoch=1)
    with pytest.raises(cc.CryptoError):
        tc.decrypt_version(tmp_path / "v.bin", tmp_path / "o", k, _pub(a), team="T", gid="H", version=2, epoch=1)


def test_epoch_change_old_key_cannot_read_new_versions(tmp_path):
    a, b = _ident("A"), _ident("B")
    k1, k2 = tc.new_project_key(), tc.new_project_key()
    removed_member_key = tc.open_project_key(tc.seal_project_key(k1, _pub(b), "T", 1), b, "T", 1)
    src = tmp_path / "v.zip"
    src.write_bytes(b"neu" * 1000)
    tc.encrypt_version(src, tmp_path / "v.bin", k2, a, team="T", gid="G", version=5, epoch=2, kind="slide")
    with pytest.raises(cc.CryptoError):
        tc.decrypt_version(tmp_path / "v.bin", tmp_path / "o", removed_member_key, _pub(a), team="T", gid="G", version=5, epoch=2)


def test_meta_and_head_and_invite_and_members():
    a, b = _ident("A"), _ident("B")
    k = tc.new_project_key()
    blob = tc.encrypt_meta(k, "T", "G", {"title": "Marktgrösse", "set": "01 Intro"})
    assert tc.decrypt_meta(k, "T", "G", blob)["title"] == "Marktgrösse"
    with pytest.raises(cc.CryptoError):
        tc.decrypt_meta(k, "T", "H", blob)
    head = {"version": 2, "path": "cloud_teams/T/G/v2.bin", "size": 10, "epoch": 1, "author_uid": "A", "at": "x", "kind": "slide"}
    head["sig"] = tc.sign_head("T", "G", head, a)
    tc.verify_head("T", "G", head, _pub(a))
    with pytest.raises(cc.CryptoError):
        tc.verify_head("T", "G", {**head, "version": 3}, _pub(a))
    with pytest.raises(cc.CryptoError):
        tc.verify_head("T", "G", head, _pub(b))
    sig = tc.sign_invite("T", a, "B", 1, "Workshop")
    tc.verify_invite("T", _pub(a), "B", 1, "Workshop", sig)
    with pytest.raises(cc.CryptoError):
        tc.verify_invite("T", _pub(a), "C", 1, "Workshop", sig)
    ms = tc.sign_members("T", 2, ["A", "B"], a)
    tc.verify_members("T", 2, ["B", "A"], _pub(a), ms)
    with pytest.raises(cc.CryptoError):
        tc.verify_members("T", 2, ["A", "B", "C"], _pub(a), ms)

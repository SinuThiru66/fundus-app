"""REST smoke tests over the routes built by fundus.mcp_server.build_server(): every GET route that needs no path
parameter answers 200 (JSON where it is JSON), plus the visibility rule of the exhibit file route and the Origin rule
of the admin settings POST."""
import pytest

from fundus import mcp_server as m
from test_exhibits import projects as projects_root  # noqa: F401  (fixture)


@pytest.fixture
def app_client(tmp_path, projects_root):
    path = tmp_path / "t.sqlite"
    m.configure(path)
    server = m.build_server()
    from mcp.server.transport_security import TransportSecuritySettings
    app = server.streamable_http_app(streamable_http_path="/mcp",
                                    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
                                    host="127.0.0.1")
    from starlette.testclient import TestClient
    c = TestClient(app)
    yield c
    m.configure(m.DEFAULT_DB)


GET_ROUTES = [
    "/api/exhibits",
    "/api/today",
    "/api/evidence",
    "/api/health",
    "/api/feedback/counts",
    "/api/trash",
    "/api/archive",
    "/api/locks",
    "/api/reviews",
    "/api/collections",
    "/api/datasets",
    "/api/datasets/catalog?slim=1",
    "/api/research?stats=1",
    "/api/photos",
    "/api/photo-groups?tree=1",
    "/api/admin/settings",
    "/api/admin/system",
    "/api/admin/setup",
    "/api/stats",
]


def test_get_routes_answer_200(app_client):
    for path in GET_ROUTES:
        r = app_client.get(path)
        assert r.status_code == 200, f"GET {path} → {r.status_code}: {r.text[:200]}"
        assert r.headers.get("content-type", "").startswith("application/json"), f"GET {path} is not JSON: {r.headers}"
        r.json()


def test_portal_index_answers_200(app_client):
    r = app_client.get("/portal/")
    assert r.status_code == 200 and "text/html" in r.headers.get("content-type", "")


def test_internal_exhibit_file_route_requires_project(app_client, projects_root):
    from test_exhibits import page, png_bytes, reg, write
    from fundus import exhibits as exx
    exx.set_policy(m._store(), "internal_default")
    res = reg(m._store(), write(projects_root, "Contoso/exhibits/gov", page("Internal slide")))
    assert m._store().db.execute("SELECT visibility FROM exhibit WHERE id = ?", (res["exhibit_id"],)).fetchone()[0] == "internal"
    sha = m._store().db.execute("SELECT v.png_sha FROM exhibit_version v JOIN exhibit e ON e.id = v.exhibit_id WHERE e.id = ?",
                                (res["exhibit_id"],)).fetchone()[0]
    name = f"{sha}.png"
    r = app_client.get(f"/exhibits/{name}")
    assert r.status_code in (403, 404), f"internal slide must not be served without ?project= → {r.status_code}"
    r = app_client.get(f"/exhibits/{name}?project=contoso")
    assert r.status_code == 200 and r.headers.get("content-type", "").startswith("image/png")


def test_foreign_origin_post_to_admin_settings_refused(app_client):
    r = app_client.post("/api/admin/settings",
                        json={"changes": {"site_label": "evil"}},
                        headers={"origin": "http://evil.example"})
    assert r.status_code == 403

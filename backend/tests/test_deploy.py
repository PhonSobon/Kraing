"""What matters when Kraing is on the internet."""
import pytest

from api import create_app


@pytest.fixture
def client(tmp_path):
    app = create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "AUDIO_DIR": str(tmp_path / "a"),
                      "DATASETS_DIR": str(tmp_path / "d"), "SECRET_KEY": "x" * 32, "SESSION_COOKIE_SECURE": False,
                      "DATABASE_URL": f"sqlite:///{(tmp_path / 'app.db').as_posix()}",
                      "ADMIN_USERNAME": "admin", "ADMIN_PASSWORD": "Xk7#mPq2w"})
    return app.test_client()


@pytest.mark.parametrize("proto, secure", [("https", True), ("http", False), (None, False)])
def test_cookie_is_secure_over_https_only(client, proto, secure):
    r = client.post("/api/auth/login", json={"username": "admin", "password": "Xk7#mPq2w"},
                    headers={"X-Forwarded-Proto": proto} if proto else {})
    assert r.status_code == 200
    cookie = r.headers["Set-Cookie"]
    assert ("Secure" in cookie) is secure and "HttpOnly" in cookie and "SameSite=Lax" in cookie


def test_nothing_is_kept_on_the_way(client):
    assert client.get("/api/auth/me").headers["Cache-Control"] == "private, no-store"

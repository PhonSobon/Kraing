"""Entry point: `python app.py` (or `flask run`). The app itself lives in the api/ package."""
import os

from api import create_app

app = create_app()

if __name__ == "__main__":
    host, port = os.environ.get("HOST") or "127.0.0.1", int(os.environ.get("PORT") or 5100)
    if os.environ.get("FLASK_DEBUG", "0") == "1":
        app.run(host=host, port=port, debug=True)
    else:       # one process (background jobs live in its memory), many threads; Docker uses gunicorn the same way
        from waitress import serve
        # keep X-Forwarded-*: the web app says there who asks and whether the page was opened over https
        serve(app, host=host, port=port, threads=8, ident=None, clear_untrusted_proxy_headers=False,
              max_request_body_size=app.config["MAX_CONTENT_LENGTH"] + 2**20)  

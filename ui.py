"""
ui.py — Mixtape demo UI

Standalone frontend server, independent of the API backend (app.py).
It serves nothing but templates/index.html and static/ — no database,
no blueprints, no dependency on the backend's create_app(). The page's
JS talks to the backend over plain HTTP using API_BASE_URL below, so
this process and the backend can be started, stopped, and restarted
independently of each other.

Run alongside the backend, in a separate terminal:

    (backend)  $env:FLASK_APP = "app:create_app"; flask run
    (ui)       python ui.py

Then open http://127.0.0.1:5001/
"""

import os
from flask import Flask, render_template

API_BASE_URL = os.environ.get("MIXTAPE_API_URL", "http://127.0.0.1:5000")
UI_PORT = int(os.environ.get("MIXTAPE_UI_PORT", "5001"))


def create_ui_app():
    app = Flask(__name__)

    @app.route("/")
    def index():
        return render_template("index.html", api_base_url=API_BASE_URL)

    return app


if __name__ == "__main__":
    app = create_ui_app()
    print(f"Mixtape UI running at http://127.0.0.1:{UI_PORT}/")
    print(f"Talking to backend API at {API_BASE_URL} (set MIXTAPE_API_URL to change)")
    app.run(port=UI_PORT, debug=True)

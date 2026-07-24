import logging
import os

from flask import Flask
from mpmt_mss.client.python import mssclient

from .extensions import db
from .poller import Poller


def _should_start_poller(app: Flask) -> bool:
    """Avoids starting the poller twice: with the Werkzeug reloader
    (debug=True), create_app() runs once in the monitor process and once in
    the reloaded child, only the latter sets WERKZEUG_RUN_MAIN.
    """
    if not app.debug:
        return True
    return os.environ.get("WERKZEUG_RUN_MAIN") == "true"


def create_app() -> Flask:
    # explicit name, not __name__: keeps app.instance_path stable regardless
    # of whether this module is imported normally or run as __main__
    # (e.g. `python -m mpmt_webui.app` vs. the `mpmt-webui` entry point)
    app = Flask("mpmt_webui", instance_relative_config=True)
    os.makedirs(app.instance_path, exist_ok=True)

    app.config.update(
        MSS_RPC_URL=os.environ.get("MSS_RPC_URL", "http://zynq:8000/rpc"),
        MSS_RPC_TIMEOUT=float(os.environ.get("MSS_RPC_TIMEOUT", "10.0")),
        POLL_INTERVAL_SECONDS=float(os.environ.get("POLL_INTERVAL_SECONDS", "10")),
        ENABLE_POLLER=os.environ.get("ENABLE_POLLER", "1") == "1",
        SQLALCHEMY_DATABASE_URI=os.environ.get(
            "DATABASE_URL", f"sqlite:///{os.path.join(app.instance_path, 'mpmt_webui.sqlite3')}"
        ),
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        SECRET_KEY=os.environ.get("SECRET_KEY", "dev"),
    )

    db.init_app(app)
    with app.app_context():
        from . import models  # noqa: F401 - registers the tables below with SQLAlchemy

        db.create_all()

    client = mssclient.MSSClient(app.config["MSS_RPC_URL"], timeout=app.config["MSS_RPC_TIMEOUT"])
    app.extensions["mss_client"] = client

    if app.config["ENABLE_POLLER"] and _should_start_poller(app):
        poller = Poller(app, client, app.config["POLL_INTERVAL_SECONDS"])
        poller.start()
        app.extensions["poller"] = poller

    from .routes.views import views_bp
    from .routes.api import api_bp

    app.register_blueprint(views_bp)
    app.register_blueprint(api_bp, url_prefix="/api")

    return app


def main():
    logging.basicConfig(level=logging.INFO)
    app = create_app()
    app.run(
        host=os.environ.get("HOST", "0.0.0.0"),
        port=int(os.environ.get("PORT", "5000")),
        debug=os.environ.get("FLASK_DEBUG", "0") == "1",
    )


if __name__ == "__main__":
    main()

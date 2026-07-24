from flask import Blueprint, current_app, render_template

views_bp = Blueprint("views", __name__)


@views_bp.get("/")
def dashboard():
    return render_template(
        "dashboard.html",
        mss_url=current_app.config["MSS_RPC_URL"],
        poll_interval=current_app.config["POLL_INTERVAL_SECONDS"],
    )

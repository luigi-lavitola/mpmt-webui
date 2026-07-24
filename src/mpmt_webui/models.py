from datetime import datetime, timezone

from .extensions import db


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class SensorReading(db.Model):
    """One snapshot of sensors.read(), taken by the poller."""

    __tablename__ = "sensor_reading"

    id = db.Column(db.Integer, primary_key=True)
    timestamp = db.Column(db.DateTime(timezone=True), nullable=False, default=_utcnow, index=True)
    data = db.Column(db.JSON, nullable=False)


class ChannelStatus(db.Model):
    """One channel's status at poll time: monitor registers when online,
    {"online": False} when defined but offline. One row per (poll, channel).
    """

    __tablename__ = "channel_status"

    id = db.Column(db.Integer, primary_key=True)
    timestamp = db.Column(db.DateTime(timezone=True), nullable=False, default=_utcnow, index=True)
    channel = db.Column(db.Integer, nullable=False, index=True)
    device_type = db.Column(db.String(8), nullable=False)
    data = db.Column(db.JSON, nullable=False)

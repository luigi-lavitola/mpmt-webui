import logging
import threading
from datetime import datetime, timezone

from mpmt_mss.client.python import mssclient

logger = logging.getLogger(__name__)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Poller:
    """Periodically reads sensors.read() and the status of every defined
    febmgr channel (online or not) and stores a snapshot in the database.

    Runs in its own thread so it doesn't block Flask request handling; each
    poll pushes its own Flask app context to use the database session.
    """

    def __init__(self, app, client: "mssclient.MSSClient", interval: float):
        self.app = app
        self.client = client
        self.interval = interval
        self._stop_event = threading.Event()
        self._thread = threading.Thread(target=self._run, name="mss-poller", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread.is_alive():
            self._thread.join(timeout=5)

    def poll_now(self) -> None:
        """Runs one poll cycle immediately, e.g. right after a control
        action, so the dashboard doesn't have to wait for the next tick.
        """
        self._poll_once()

    def _run(self) -> None:
        while not self._stop_event.is_set():
            self._poll_once()
            self._stop_event.wait(self.interval)

    def _poll_once(self) -> None:
        with self.app.app_context():
            self._poll_sensors()
            self._poll_channel_status()

    def _poll_sensors(self) -> None:
        from .extensions import db
        from .models import SensorReading

        try:
            data = self.client.sensors.read()
        except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError):
            logger.exception("sensors.read() failed")
            return

        db.session.add(SensorReading(timestamp=_utcnow(), data=data))
        db.session.commit()

    def _poll_channel_status(self) -> None:
        from .extensions import db
        from .models import ChannelStatus

        try:
            pmt_channels = set(self.client.febmgr.getDefinedChannels(channel_type=mssclient.DeviceType.PMT))
            led_channels = set(self.client.febmgr.getDefinedChannels(channel_type=mssclient.DeviceType.LED))
            online_status = self.client.febmgr.getStatus()
        except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError):
            logger.exception("failed to poll channel status")
            return

        online_status = {int(channel): fields for channel, fields in online_status.items()}
        now = _utcnow()

        for channel in sorted(pmt_channels | led_channels):
            device_type = "PMT" if channel in pmt_channels else "LED"
            fields = online_status.get(channel)
            if fields is None:
                payload = {"online": False}
            else:
                payload = {"online": True, **{k: v for k, v in fields.items() if k != "type"}}
            db.session.add(
                ChannelStatus(timestamp=now, channel=channel, device_type=device_type, data=payload)
            )
        db.session.commit()

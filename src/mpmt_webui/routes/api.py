import json

from flask import Blueprint, current_app, jsonify, request
from mpmt_mss.client.python import mssclient
from sqlalchemy import func

from ..extensions import db
from ..models import ChannelStatus, SensorReading

api_bp = Blueprint("api", __name__)


def _client() -> "mssclient.MSSClient":
    return current_app.extensions["mss_client"]


def _poll_now() -> None:
    poller = current_app.extensions.get("poller")
    if poller is not None:
        poller.poll_now()


def _rpc_error_response(exc: Exception):
    if isinstance(exc, mssclient.JsonRpcError):
        return jsonify(error=exc.message, code=exc.code, data=exc.data), 400
    return jsonify(error=str(exc)), 502


def _is_value_string_item(x) -> bool:
    return isinstance(x, dict) and "value" in x and "string" in x


def _flatten_channel_fields(data: dict) -> dict:
    """Turns nested {"value": v, "string": s} fields (status, alarm, ...) as
    returned by febmgr.getStatus() into a single "s (v)" display string, and
    JSON-encodes any other nested dict/list (e.g. LED "channels") so every
    value is a flat, displayable scalar.
    """
    flat = {}
    for key, val in data.items():
        if _is_value_string_item(val):
            flat[key] = f"{val['string']} ({val['value']})"
        elif isinstance(val, (dict, list)):
            flat[key] = json.dumps(val, ensure_ascii=False)
        else:
            flat[key] = val
    return flat


def _flatten_sensor_reading(data: dict) -> dict:
    """Turns the HouseKeeping.read() shape
    {"tla2024": [{"label": "+5.0V", "unit": "V", "value": 4.61}, ...], ...}
    into flat "sensor.label (unit)" -> value pairs for display.
    """
    flat = {}
    for sensor_name, items in data.items():
        for item in items:
            label = f"{sensor_name}.{item['label']}"
            unit = item.get("unit")
            if unit:
                label = f"{label} ({unit})"
            flat[label] = item["value"]
    return flat


# -- channel status -----------------------------------------------------

@api_bp.get("/status")
def get_status():
    subq = (
        db.session.query(ChannelStatus.channel, func.max(ChannelStatus.id).label("max_id"))
        .group_by(ChannelStatus.channel)
        .subquery()
    )
    rows = (
        db.session.query(ChannelStatus)
        .join(subq, ChannelStatus.id == subq.c.max_id)
        .order_by(ChannelStatus.channel)
        .all()
    )
    return jsonify(
        [
            {
                "channel": row.channel,
                "device_type": row.device_type,
                "timestamp": row.timestamp.isoformat(),
                **_flatten_channel_fields(row.data),
            }
            for row in rows
        ]
    )


@api_bp.get("/channel/<int:channel>/history")
def get_channel_history(channel):
    limit = request.args.get("limit", 100, type=int)
    rows = (
        ChannelStatus.query.filter_by(channel=channel)
        .order_by(ChannelStatus.id.desc())
        .limit(limit)
        .all()
    )
    rows.reverse()
    return jsonify(
        [{"timestamp": row.timestamp.isoformat(), **_flatten_channel_fields(row.data)} for row in rows]
    )


# -- sensors --------------------------------------------------------------

@api_bp.get("/sensors")
def get_sensors():
    row = SensorReading.query.order_by(SensorReading.id.desc()).first()
    if row is None:
        return jsonify(timestamp=None, readings={})
    return jsonify(timestamp=row.timestamp.isoformat(), readings=_flatten_sensor_reading(row.data))


@api_bp.get("/sensors/history")
def get_sensors_history():
    limit = request.args.get("limit", 100, type=int)
    rows = SensorReading.query.order_by(SensorReading.id.desc()).limit(limit).all()
    rows.reverse()
    return jsonify(
        [{"timestamp": row.timestamp.isoformat(), **_flatten_sensor_reading(row.data)} for row in rows]
    )


# -- controls ---------------------------------------------------------------

@api_bp.post("/channel/<int:channel>/enable")
def enable_channel(channel):
    try:
        _client().febmgr.enableChannel(channel)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True)


@api_bp.post("/channel/<int:channel>/disable")
def disable_channel(channel):
    try:
        _client().febmgr.disableChannel(channel)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True)


@api_bp.post("/enable_all")
def enable_all():
    try:
        channels = _client().febmgr.getDefinedChannels()
        _client().febmgr.enableChannels(channels)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True, channels=channels)


@api_bp.post("/disable_all")
def disable_all():
    try:
        channels = _client().febmgr.getDefinedChannels()
        _client().febmgr.disableChannels(channels)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True, channels=channels)


@api_bp.post("/pmt/<int:channel>/voltage")
def set_pmt_voltage(channel):
    payload = request.get_json(silent=True) or {}
    if "value" not in payload:
        return jsonify(error="missing 'value'"), 400
    try:
        value = int(payload["value"])
    except (TypeError, ValueError):
        return jsonify(error="'value' must be an integer"), 400

    try:
        _client().febmgr.setPMTVoltageSet(channel, value)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True)


@api_bp.post("/pmt/<int:channel>/power_on")
def pmt_power_on(channel):
    try:
        _client().febmgr.powerPMTOn(channel)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True)


@api_bp.post("/pmt/<int:channel>/power_off")
def pmt_power_off(channel):
    try:
        _client().febmgr.powerPMTOff(channel)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)
    _poll_now()
    return jsonify(ok=True)


def _pmt_power_all(power_fn):
    """Calls power_fn(channel) for every defined PMT channel; there is no
    bulk power on/off method server-side, only a per-channel one. A failure
    on one channel doesn't stop the others -- their per-channel errors are
    collected and returned alongside the successful ones.
    """
    try:
        channels = _client().febmgr.getDefinedChannels(channel_type=mssclient.DeviceType.PMT)
    except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
        return _rpc_error_response(exc)

    errors = {}
    for channel in channels:
        try:
            power_fn(channel)
        except (mssclient.JsonRpcError, mssclient.JsonRpcTransportError) as exc:
            errors[channel] = str(exc)

    _poll_now()
    return jsonify(ok=not errors, channels=channels, errors=errors)


@api_bp.post("/pmt/power_on_all")
def pmt_power_on_all():
    return _pmt_power_all(_client().febmgr.powerPMTOn)


@api_bp.post("/pmt/power_off_all")
def pmt_power_off_all():
    return _pmt_power_all(_client().febmgr.powerPMTOff)

const REFRESH_MS = (window.POLL_INTERVAL_SECONDS || 10) * 1000;

function showError(message) {
    const banner = document.getElementById("error-banner");
    if (!message) {
        banner.hidden = true;
        banner.textContent = "";
        return;
    }
    banner.hidden = false;
    banner.textContent = message;
}

async function apiGet(path) {
    const resp = await fetch(path);
    if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.error || `${resp.status} ${resp.statusText}`);
    }
    return resp.json();
}

async function apiPost(path, body) {
    const resp = await fetch(path, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `${resp.status} ${resp.statusText}`);
    }
    return resp.json();
}

function fmt(value) {
    return value === undefined || value === null || value === "" ? "-" : value;
}

function td(value) {
    const cell = document.createElement("td");
    cell.textContent = fmt(value);
    return cell;
}

function renderChannels(rows) {
    const tbody = document.querySelector("#channels-table tbody");
    tbody.innerHTML = "";

    for (const row of rows) {
        const tr = document.createElement("tr");
        tr.className = row.online ? "online" : "offline";

        tr.appendChild(td(row.channel));
        tr.appendChild(td(row.device_type));
        tr.appendChild(td(row.online ? "online" : "offline"));
        tr.appendChild(td(row.status));
        tr.appendChild(td(row.alarm));
        tr.appendChild(td(row.Vset));
        tr.appendChild(td(row.V));
        tr.appendChild(td(row.I));
        tr.appendChild(td(row.T));
        tr.appendChild(td(row.threshold));

        const actions = document.createElement("td");
        actions.className = "actions-cell";

        const toggleBtn = document.createElement("button");
        toggleBtn.className = "btn btn-small" + (row.online ? " btn-danger" : "");
        toggleBtn.textContent = row.online ? "Disable" : "Enable";
        toggleBtn.onclick = () => toggleChannel(row.channel, row.online);
        actions.appendChild(toggleBtn);

        if (row.device_type === "PMT") {
            const powerBtn = document.createElement("button");
            powerBtn.className = "btn btn-small";
            powerBtn.textContent = "Power";
            powerBtn.title = "Toggle PMT power coil (independent from channel enable/disable)";
            powerBtn.onclick = () => togglePmtPower(row.channel);
            actions.appendChild(powerBtn);

            const vInput = document.createElement("input");
            vInput.type = "number";
            vInput.className = "voltage-input";
            vInput.placeholder = String(fmt(row.Vset));
            actions.appendChild(vInput);

            const vBtn = document.createElement("button");
            vBtn.className = "btn btn-small";
            vBtn.textContent = "Set V";
            vBtn.onclick = () => setPmtVoltage(row.channel, vInput.value);
            actions.appendChild(vBtn);
        }

        tr.appendChild(actions);
        tbody.appendChild(tr);
    }
}

function renderSensors(readings) {
    const tbody = document.querySelector("#sensors-table tbody");
    tbody.innerHTML = "";

    const entries = Object.entries(readings).sort(([a], [b]) => a.localeCompare(b));
    for (const [label, value] of entries) {
        const tr = document.createElement("tr");
        tr.appendChild(td(label));
        tr.appendChild(td(value));
        tbody.appendChild(tr);
    }
}

async function toggleChannel(channel, isOnline) {
    const action = isOnline ? "disable" : "enable";
    try {
        await apiPost(`/api/channel/${channel}/${action}`);
        showError(null);
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

async function togglePmtPower(channel) {
    const on = confirm(`Channel ${channel}: OK = power ON, Cancel = power OFF`);
    try {
        await apiPost(`/api/pmt/${channel}/${on ? "power_on" : "power_off"}`);
        showError(null);
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

async function setPmtVoltage(channel, value) {
    if (value === "" || value === null) return;
    try {
        await apiPost(`/api/pmt/${channel}/voltage`, { value: Number(value) });
        showError(null);
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

async function enableAll() {
    if (!confirm("Enable ALL defined channels?")) return;
    try {
        await apiPost("/api/enable_all");
        showError(null);
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

async function disableAll() {
    if (!confirm("Disable ALL defined channels?")) return;
    try {
        await apiPost("/api/disable_all");
        showError(null);
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

function reportPerChannelErrors(result, action) {
    const failed = Object.keys(result.errors || {});
    if (failed.length) {
        showError(`${action} failed for channel(s): ${failed.join(", ")}`);
    } else {
        showError(null);
    }
}

async function powerOnAll() {
    if (!confirm("Power ON all PMT channels?")) return;
    try {
        const result = await apiPost("/api/pmt/power_on_all");
        reportPerChannelErrors(result, "Power ON");
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

async function powerOffAll() {
    if (!confirm("Power OFF all PMT channels?")) return;
    try {
        const result = await apiPost("/api/pmt/power_off_all");
        reportPerChannelErrors(result, "Power OFF");
    } catch (err) {
        showError(err.message);
    }
    await refresh();
}

// -- History chart: single-series line chart over a stored field ---------
//
// One series at a time (the field picker names it), so no legend is drawn.
// Mark specs: 2px line, ~10% opacity area wash, hairline recessive
// gridlines, an end marker+label. Crosshair+tooltip and a raw-table toggle
// give every value a non-hover path, per the dataviz interaction guidelines.

const historyCanvas = document.getElementById("history-canvas");
const historyTooltip = document.getElementById("history-tooltip");
let historyPoints = [];
let historyLayout = null;

function numericFieldsFromChannelRow(row) {
    const skip = new Set(["channel", "device_type", "timestamp", "online"]);
    return Object.keys(row).filter((k) => !skip.has(k) && typeof row[k] === "number");
}

function numericFieldsFromSensorReadings(readings) {
    return Object.keys(readings).filter((k) => typeof readings[k] === "number");
}

function populateHistorySources(channelRows, sensorReadings) {
    const select = document.getElementById("history-source");
    const previous = select.value;
    select.innerHTML = "";

    const sensorFields = numericFieldsFromSensorReadings(sensorReadings);
    if (sensorFields.length) {
        const group = document.createElement("optgroup");
        group.label = "Sensors";
        for (const field of sensorFields.sort()) {
            const opt = document.createElement("option");
            opt.value = `sensor:${field}`;
            opt.textContent = field;
            group.appendChild(opt);
        }
        select.appendChild(group);
    }

    for (const row of channelRows) {
        const fields = numericFieldsFromChannelRow(row);
        if (!fields.length) continue;
        const group = document.createElement("optgroup");
        group.label = `Channel ${row.channel} (${row.device_type})`;
        for (const field of fields) {
            const opt = document.createElement("option");
            opt.value = `channel:${row.channel}:${field}`;
            opt.textContent = field;
            group.appendChild(opt);
        }
        select.appendChild(group);
    }

    if (previous && [...select.options].some((o) => o.value === previous)) {
        select.value = previous;
    } else if (select.options.length) {
        select.selectedIndex = 0;
    }
}

async function fetchHistoryPoints(source, limit) {
    if (!source) return [];
    const [kind, ...rest] = source.split(":");
    if (kind === "sensor") {
        const [field] = rest;
        const rows = await apiGet(`/api/sensors/history?limit=${limit}`);
        return rows.filter((r) => typeof r[field] === "number").map((r) => ({ t: new Date(r.timestamp), v: r[field] }));
    }
    if (kind === "channel") {
        const [channel, field] = rest;
        const rows = await apiGet(`/api/channel/${channel}/history?limit=${limit}`);
        return rows.filter((r) => typeof r[field] === "number").map((r) => ({ t: new Date(r.timestamp), v: r[field] }));
    }
    return [];
}

function formatValue(v) {
    if (Math.abs(v) >= 1000) return v.toFixed(0);
    if (Math.abs(v) >= 10) return v.toFixed(1);
    if (Math.abs(v) >= 1) return v.toFixed(2);
    return v.toFixed(3);
}

function formatTime(d) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function hexToRgba(hex, alpha) {
    const h = hex.trim().replace("#", "");
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function renderHistoryChart(hoverIndex) {
    const ctx = historyCanvas.getContext("2d");
    const cssWidth = historyCanvas.parentElement.clientWidth;
    const cssHeight = historyCanvas.parentElement.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    historyCanvas.width = cssWidth * dpr;
    historyCanvas.height = cssHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const style = getComputedStyle(document.documentElement);
    const fg = style.getPropertyValue("--fg").trim();
    const muted = style.getPropertyValue("--muted").trim();
    const border = style.getPropertyValue("--border").trim();
    const accent = style.getPropertyValue("--accent").trim();
    const surface = style.getPropertyValue("--card-bg").trim();

    const padL = 46, padR = 12, padT = 12, padB = 20;
    const plotW = cssWidth - padL - padR;
    const plotH = cssHeight - padT - padB;

    ctx.font = "11px system-ui, sans-serif";

    if (!historyPoints.length) {
        ctx.fillStyle = muted;
        ctx.fillText("No data yet for this field", padL, padT + plotH / 2);
        historyLayout = null;
        return;
    }

    const values = historyPoints.map((p) => p.v);
    let minV = Math.min(...values);
    let maxV = Math.max(...values);
    if (minV === maxV) { minV -= 1; maxV += 1; }
    const spanV = maxV - minV;

    const xFor = (i) => padL + (historyPoints.length === 1 ? plotW / 2 : (i / (historyPoints.length - 1)) * plotW);
    const yFor = (v) => padT + plotH - ((v - minV) / spanV) * plotH;

    // recessive gridlines + y ticks
    const ticks = 3;
    for (let i = 0; i <= ticks; i++) {
        const v = minV + (spanV * i) / ticks;
        const y = Math.round(yFor(v)) + 0.5;
        ctx.strokeStyle = border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillStyle = muted;
        ctx.fillText(formatValue(v), 2, y + 3);
    }

    // area wash (10% opacity)
    ctx.beginPath();
    ctx.moveTo(xFor(0), yFor(historyPoints[0].v));
    historyPoints.forEach((p, i) => ctx.lineTo(xFor(i), yFor(p.v)));
    ctx.lineTo(xFor(historyPoints.length - 1), padT + plotH);
    ctx.lineTo(xFor(0), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = hexToRgba(accent, 0.1);
    ctx.fill();

    // line (2px, round join/cap)
    ctx.beginPath();
    historyPoints.forEach((p, i) => {
        const x = xFor(i), y = yFor(p.v);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // end marker + surface ring, end value label (text token, not series color)
    const lastIdx = historyPoints.length - 1;
    const lx = xFor(lastIdx), ly = yFor(historyPoints[lastIdx].v);
    ctx.beginPath();
    ctx.arc(lx, ly, 5, 0, Math.PI * 2);
    ctx.fillStyle = surface;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(lx, ly, 4, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();

    ctx.fillStyle = fg;
    const endLabel = formatValue(historyPoints[lastIdx].v);
    const endLabelWidth = ctx.measureText(endLabel).width;
    ctx.fillText(endLabel, Math.min(lx + 8, cssWidth - padR - endLabelWidth), ly - 8 < padT + 10 ? ly + 16 : ly - 8);

    // x-axis start/end time labels
    ctx.fillStyle = muted;
    ctx.fillText(formatTime(historyPoints[0].t), padL, cssHeight - 4);
    const endTimeLabel = formatTime(historyPoints[lastIdx].t);
    ctx.fillText(endTimeLabel, padL + plotW - ctx.measureText(endTimeLabel).width, cssHeight - 4);

    // crosshair + hovered point
    if (hoverIndex !== null && hoverIndex >= 0 && hoverIndex < historyPoints.length) {
        const p = historyPoints[hoverIndex];
        const x = xFor(hoverIndex), y = yFor(p.v);
        ctx.strokeStyle = muted;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, padT);
        ctx.lineTo(Math.round(x) + 0.5, padT + plotH);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fillStyle = surface;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
    }

    historyLayout = { padL, plotW };
}

function renderHistoryTable() {
    const tbody = document.querySelector("#history-table tbody");
    tbody.innerHTML = "";
    for (const p of historyPoints) {
        const tr = document.createElement("tr");
        tr.appendChild(td(formatTime(p.t)));
        tr.appendChild(td(formatValue(p.v)));
        tbody.appendChild(tr);
    }
}

function showHistoryTooltip(hoverIndex) {
    if (hoverIndex === null || !historyLayout) {
        historyTooltip.hidden = true;
        return;
    }
    const p = historyPoints[hoverIndex];
    const x = historyLayout.padL + (historyPoints.length === 1 ? historyLayout.plotW / 2 : (hoverIndex / (historyPoints.length - 1)) * historyLayout.plotW);

    historyTooltip.innerHTML = "";
    const valueEl = document.createElement("div");
    valueEl.className = "tooltip-value";
    valueEl.textContent = formatValue(p.v);
    const timeEl = document.createElement("div");
    timeEl.className = "tooltip-time";
    timeEl.textContent = formatTime(p.t);
    historyTooltip.appendChild(valueEl);
    historyTooltip.appendChild(timeEl);

    historyTooltip.style.left = `${x}px`;
    historyTooltip.style.top = "8px";
    historyTooltip.hidden = false;
}

function nearestHistoryIndex(clientX) {
    if (!historyLayout || !historyPoints.length) return null;
    const rect = historyCanvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const ratio = Math.min(Math.max((x - historyLayout.padL) / historyLayout.plotW, 0), 1);
    return Math.round(ratio * (historyPoints.length - 1));
}

historyCanvas.addEventListener("pointermove", (evt) => {
    const idx = nearestHistoryIndex(evt.clientX);
    renderHistoryChart(idx);
    showHistoryTooltip(idx);
});
historyCanvas.addEventListener("pointerleave", () => {
    renderHistoryChart(null);
    showHistoryTooltip(null);
});

document.getElementById("history-table-toggle").addEventListener("click", (evt) => {
    const wrap = document.getElementById("history-table-wrap");
    wrap.hidden = !wrap.hidden;
    evt.target.textContent = wrap.hidden ? "Show table" : "Hide table";
});

async function updateHistoryChart() {
    const source = document.getElementById("history-source").value;
    const limit = document.getElementById("history-limit").value || 100;
    try {
        historyPoints = await fetchHistoryPoints(source, limit);
        showError(null);
    } catch (err) {
        historyPoints = [];
        showError(err.message);
    }
    renderHistoryChart(null);
    renderHistoryTable();
}

document.getElementById("history-source").addEventListener("change", updateHistoryChart);
document.getElementById("history-limit").addEventListener("change", updateHistoryChart);
window.addEventListener("resize", () => renderHistoryChart(null));

async function refresh() {
    try {
        const [channels, sensors] = await Promise.all([apiGet("/api/status"), apiGet("/api/sensors")]);
        renderChannels(channels);
        renderSensors(sensors.readings || {});
        populateHistorySources(channels, sensors.readings || {});
        await updateHistoryChart();
        document.getElementById("last-updated").textContent =
            "Last updated: " + new Date().toLocaleTimeString();
        showError(null);
    } catch (err) {
        showError(err.message);
    }
}

document.getElementById("enable-all").addEventListener("click", enableAll);
document.getElementById("disable-all").addEventListener("click", disableAll);
document.getElementById("power-on-all").addEventListener("click", powerOnAll);
document.getElementById("power-off-all").addEventListener("click", powerOffAll);

refresh();
setInterval(refresh, REFRESH_MS);

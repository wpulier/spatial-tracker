import { signals } from "../web/dist/experiments.js";

// Plot five seconds of local, scalar data. No images enter the trace or the share format.
export function createTrace(canvas) {
  const ctx = canvas.getContext("2d");
  let history = [];
  return {
    seed(time, values, fired) {
      history.push({ time, values, fired });
    },
    reset() {
      history = [];
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    plot(time, values, names, fired) {
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        ratio = Math.min(devicePixelRatio, 2);
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
        canvas.width = Math.round(w * ratio);
        canvas.height = Math.round(h * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      history.push({ time, values, fired });
      while (history.length > 1 && history[0].time < time - 5000) history.shift();
      const x = (t) => w - ((time - t) * w) / 5000 - 6;
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#ffffff22";
      ctx.beginPath();
      for (let i = 0; i <= 20; i++) {
        ctx.moveTo((i * w) / 20, 0);
        ctx.lineTo((i * w) / 20, h);
      }
      ctx.stroke();
      for (const point of history) {
        if (!point.fired) continue;
        ctx.strokeStyle = "#e1ff8e99";
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.moveTo(x(point.time), 0);
        ctx.lineTo(x(point.time), h);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const height = h / names.length;
      names.forEach((key, i) => {
        const color = ["#e2ff82", "#ffffff", "#9ff6ff", "#ffcf9c", "#ffc9ee"][i % 5];
        const spec = signals[key],
          top = i * height;
        const limit = key.startsWith("face.")
          ? 55
          : key === "geometry.lines"
            ? 25
            : key === "hands.count"
              ? 3
              : spec.max;
        const low = key.startsWith("face.") ? -55 : spec.min;
        const y = (v) =>
          top + height - 13 - Math.max(0, Math.min(1, (v - low) / (limit - low))) * (height - 45);
        ctx.lineWidth = 1;
        ctx.strokeStyle = "#ffffff30";
        for (let j = 0; j < 4; j++) {
          const row = top + 32 + (j * (height - 45)) / 3;
          ctx.beginPath();
          ctx.moveTo(0, row);
          ctx.lineTo(w, row);
          ctx.stroke();
        }
        ctx.fillStyle = color;
        ctx.font = "500 14px ui-monospace, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText(key, 1, top + 18);
        ctx.textAlign = "right";
        ctx.fillText(Number.isFinite(values[key]) ? String(+values[key].toFixed(2)) : "—", w - 2, top + 18);
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = color;
        let pen = false,
          last;
        ctx.beginPath();
        for (const point of history) {
          const v = point.values[key];
          if (!Number.isFinite(v)) {
            pen = false;
            continue;
          }
          if (pen && point.time - last < 500) ctx.lineTo(x(point.time), y(v));
          else ctx.moveTo(x(point.time), y(v));
          pen = true;
          last = point.time;
        }
        ctx.stroke();
        if (Number.isFinite(values[key])) {
          ctx.beginPath();
          ctx.arc(x(time), y(values[key]), 5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    },
  };
}

/* DPR-aware hand-drawn <canvas> balance chart (Step 10) */
window.DeskChart = (function () {
  function draw(canvas, points, marks) {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(10, Math.floor(rect.width));
    const h = Math.max(10, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!points || points.length < 2) {
      ctx.strokeStyle = "rgba(84,84,88,0.55)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, h * 0.5);
      ctx.lineTo(w, h * 0.5);
      ctx.stroke();
      return;
    }

    const vals = points.map((p) => Number(p.value));
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;
    const padY = 18;
    const xOf = (i) => (i / (points.length - 1)) * w;
    const yOf = (v) => h - padY - ((v - minV) / span) * (h - padY * 2);

    // Dashed start line
    const yStart = yOf(vals[0]);
    ctx.save();
    ctx.strokeStyle = "rgba(235,235,245,0.28)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, yStart);
    ctx.lineTo(w, yStart);
    ctx.stroke();
    ctx.restore();

    // Line & gradient fill
    const isUp = vals[vals.length - 1] >= vals[0];
    const stroke = isUp ? "#00d35a" : "#ff453a";
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, isUp ? "rgba(0,211,90,0.24)" : "rgba(255,69,58,0.24)");
    grad.addColorStop(1, "rgba(0,0,0,0)");

    ctx.beginPath();
    points.forEach((p, i) => {
      const x = xOf(i);
      const y = yOf(Number(p.value));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();

    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  return { draw };
})();

"use strict";

// The handles are grid tracks, so resizing also resizes the canvases.
const compactWorkspace = matchMedia("(max-width: 1050px)");
const widePreview = matchMedia("(min-width: 1180px)");
const workspace = document.querySelector("main");
const viewports = document.querySelector(".viewports");
let sizes = {};
try { sizes = JSON.parse(localStorage.getItem("tme.workspace")) || {}; } catch { /* use defaults */ }

function splitHandle(id, target, track) {
  const handle = document.getElementById(id);
  const layout = () => {
    if (id === "splitPreview") return [widePreview.matches ? "between" : "stacked", !widePreview.matches, 1];
    if (compactWorkspace.matches) return id === "splitLeft" ? ["lower", true, -1] : ["lower-right", false, -1];
    return [id === "splitLeft" ? "catalogue" : "inspector", false, id === "splitLeft" ? 1 : -1];
  };
  function measure() {
    const [key, vertical, sign] = layout();
    const dimension = vertical ? "height" : "width";
    const total = target.getBoundingClientRect()[dimension];
    const ratio = track().getBoundingClientRect()[dimension] / (total || 1) * 100;
    return { key, vertical, sign, total, ratio };
  }
  function sync() {
    if (handle.hidden) return;
    const { vertical, ratio } = measure();
    handle.setAttribute("aria-orientation", vertical ? "horizontal" : "vertical");
    handle.setAttribute("aria-valuenow", String(Math.round(ratio)));
  }
  function setSize(key, value) {
    if (value == null) delete sizes[key];
    else sizes[key] = value;
    const prop = "--" + key;
    if (value == null) target.style.removeProperty(prop);
    else target.style.setProperty(prop, value + "%");
    sync();
  }
  function remember() { localStorage.setItem("tme.workspace", JSON.stringify(sizes)); }
  function resizeFrom(start, delta) {
    const { key, total, ratio, sign } = start;
    if (!total) return;
    const bounds = key === "catalogue" || key === "inspector" ? [0, 30] :
      key === "lower" ? [14, 55] : [22, 78];
    setSize(key, Math.max(bounds[0], Math.min(bounds[1], ratio + sign * delta / total * 100)));
  }
  let pointer;
  const coordinate = (event, vertical) => vertical ? event.clientY : event.clientX;
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const start = measure();
    pointer = { ...start, id: event.pointerId, at: coordinate(event, start.vertical) };
    handle.focus();
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add("resizing", pointer.vertical ? "split-y" : "split-x");
    event.preventDefault();
  });
  handle.addEventListener("pointermove", event => {
    if (pointer?.id === event.pointerId) resizeFrom(pointer, coordinate(event, pointer.vertical) - pointer.at);
  });
  handle.addEventListener("lostpointercapture", () => {
    pointer = null;
    document.body.classList.remove("resizing", "split-x", "split-y");
    remember();
  });
  const reset = () => { setSize(layout()[0], null); remember(); };
  handle.addEventListener("dblclick", reset);
  handle.addEventListener("keydown", event => {
    const start = measure();
    const previous = start.vertical ? "ArrowUp" : "ArrowLeft";
    const next = start.vertical ? "ArrowDown" : "ArrowRight";
    if (event.key === "Home") reset();
    else if (event.key === previous || event.key === next) resizeFrom(start, event.key === previous ? -24 : 24);
    else return;
    event.preventDefault();
    event.stopPropagation();
    remember();
  });
  new ResizeObserver(sync).observe(target);
  new ResizeObserver(sync).observe(handle);
}

for (const [key, target] of [["catalogue", workspace], ["inspector", workspace],
  ["lower", workspace], ["lower-right", workspace], ["between", viewports], ["stacked", viewports]]) {
  if (Number.isFinite(sizes[key])) target.style.setProperty("--" + key, sizes[key] + "%");
}
splitHandle("splitLeft", workspace, () => compactWorkspace.matches ? document.querySelector("aside.right") : document.querySelector("aside.left"));
splitHandle("splitRight", workspace, () => document.querySelector("aside.right"));
splitHandle("splitPreview", viewports, () => document.querySelector(".mapwrap"));

import { parseStack } from "./stack.js";

const query = new URLSearchParams(location.search);
const legacy =
  ["mode", "experiment", "stack"].some((k) => query.has(k)) ||
  ["#recipes", "#docs", "#integrate", "#community", "#test-lab", "#export-lab"].includes(location.hash) ||
  parseStack(location.href);

async function boot() {
  if (legacy) {
    await import("./style.css");
    document.body.hidden = false;
    document.title = "Computer vision recipes · Spatial Tracker";
    await import("./main.js");
  } else await import("./library.js");
}
boot().catch((error) => {
  console.error(error);
  document.body.replaceChildren(
    document.createTextNode("Couldn’t load Spatial Tracker. Check your connection and reload."),
  );
  document.body.hidden = false;
});

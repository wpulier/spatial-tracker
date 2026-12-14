import { createTracker } from "spatial-tracker";
import { options } from "./gesture.mjs";

let slide = 1;
const next = () => {
  document.querySelector("output").textContent = "Slide " + ++slide;
};
const button = document.querySelector("#camera");
const status = document.querySelector("#status");
document.querySelector("#next").onclick = next;
const tracker = createTracker({ ...options, actions: { next } });
tracker.subscribe((frame) => {
  status.textContent = frame.hands.length
    ? "Hand detected"
    : frame.routingStatus?.hands?.reason || "Show a hand";
});
let active = false;
button.onclick = async () => {
  if (active) {
    tracker.stop();
    active = false;
    status.textContent = "";
    button.textContent = "Start camera";
    return;
  }
  active = true;
  button.textContent = "Stop camera";
  try {
    await tracker.start();
  } catch (error) {
    status.textContent = error.message;
    button.textContent = "Start camera";
    active = false;
  }
};
window.addEventListener("pagehide", () => {
  tracker.stop();
  active = false;
  button.textContent = "Start camera";
});

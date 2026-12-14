"use client";
import React, { useEffect, useRef, useState } from "react";
import { createTracker } from "spatial-tracker";

export default function Controls() {
  const ref = useRef(null);
  const [active, setActive] = useState(false);
  const [count, setCount] = useState(0);
  const [error, setError] = useState("");
  const next = () => setCount((value) => value + 1);
  useEffect(() => {
    const tracker = createTracker({ capabilities: ["hands"], actions: { select: next } });
    ref.current = tracker;
    return () => {
      ref.current = null;
      tracker.dispose();
    };
  }, []);

  async function toggle() {
    const tracker = ref.current;
    if (!tracker) return;
    setError("");
    setActive(!active);
    if (active) return tracker.stop();
    try {
      await tracker.start();
    } catch (err) {
      if (ref.current === tracker) {
        setActive(false);
        setError(err.message);
      }
    }
  }

  return (
    <main>
      <h1>Pinch to select</h1>
      <button onClick={toggle}>{active ? "Stop camera" : "Start camera"}</button>
      <button onClick={next}>Select</button>
      <p role="status">{error || "Selections " + count}</p>
    </main>
  );
}

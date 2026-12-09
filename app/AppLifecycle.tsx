"use client";
import { useEffect } from "react";

/** Browser-only release lifecycle; UI and error recovery stay React-owned. */
export default function AppLifecycle() {
  useEffect(() => {
    // iOS Safari can ignore viewport scale limits. Cancel only its pinch
    // gestures so ordinary taps, swipes, and scrolling keep their behavior.
    const preventPinch = (event: Event) => event.preventDefault();
    const gestureOptions = { capture: true, passive: false };
    document.addEventListener("gesturestart", preventPinch, gestureOptions);
    document.addEventListener("gesturechange", preventPinch, gestureOptions);
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const paint = () => {
      if (document.querySelector(".reader-shell")) return;
      const preference = document.documentElement.dataset.rrTheme;
      const dark = preference === "dark" || (preference !== "light" && scheme.matches);
      const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (meta) { meta.removeAttribute("media"); meta.content = dark ? "#000000" : "#ffffff"; }
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-rr-theme"] });
    scheme.addEventListener("change", paint);
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => {});
    return () => {
      document.removeEventListener("gesturestart", preventPinch, true);
      document.removeEventListener("gesturechange", preventPinch, true);
      observer.disconnect();
      scheme.removeEventListener("change", paint);
    };
  }, []);
  return null;
}

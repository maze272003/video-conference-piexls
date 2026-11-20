import { createRoot } from "react-dom/client";
// CSP: strict script-src forbids eval; install Pixi's official no-eval path before
// any rendering system is constructed.
import "pixi.js/unsafe-eval";
import { App } from "./ui/App";
import "./styles.css";
import "./theme-gba.css";

createRoot(document.getElementById("root")!).render(<App />);

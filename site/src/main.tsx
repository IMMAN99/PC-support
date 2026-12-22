import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../assets/vazirmatn-inlined.css";
import "../../assets/glisse-tokens.css";
import "./site.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "../../assets/vazirmatn-inlined.css";
import "./styles.css";
import "../../assets/glisse-tokens.css";
import { App } from "./App";
import { SessionProvider } from "./session";
import { applyTheme, readPref } from "./theme";

applyTheme(readPref());   // data-theme is always "light" or "dark" (auto is resolved from the device), so Glisse never falls back to the system alone

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);

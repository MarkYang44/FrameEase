import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { MaterialProvider } from "./components/Material";
import { useStore } from "./lib/store";
import "./styles.css";
import "./tokens.css";

// Dev builds expose the store for automated UI checks (never in production bundles).
if (import.meta.env.DEV) (window as unknown as { __fe: typeof useStore }).__fe = useStore;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MaterialProvider><App /></MaterialProvider>
  </StrictMode>,
);

// First: the extensions register (web/src/ext) before any other module of the app runs.
import "@/ext/load";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { queryClient } from "@/app/queryClient";
import { router } from "@/app/router";
import { Toaster } from "@/components/ui/sonner";
import { registerServiceWorker } from "@/lib/push";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  </StrictMode>,
);

// Web push (public/sw.js): a tapped notification opens its path in this window.
registerServiceWorker((path) => void router.navigate(path));

import base from "./vitest.config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";
export default {...base, plugins:[vitestRunTemp(),react(),tailwindcss()]};

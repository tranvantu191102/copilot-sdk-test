import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        base: "#f8f9fb",
        panel: "#ffffff",
        border: "#e6e8ee",
        primary: "#1a73e8",
        copilot: "#111827",
        user: "#1f2937"
      },
      boxShadow: {
        subtle: "0 1px 2px rgba(0, 0, 0, 0.06)"
      }
    }
  },
  plugins: []
} satisfies Config;

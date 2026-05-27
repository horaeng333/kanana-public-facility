import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        category: {
          library: "#2563eb",
          night: "#7c3aed",
          toy: "#ec4899",
        },
      },
    },
  },
  plugins: [],
};

export default config;

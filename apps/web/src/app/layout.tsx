import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/sora";
import "./styles.css";
import PwaRegister from "./pwa-register";

export const metadata: Metadata = {
  title: "Flowboard — clear work, together",
  description: "A realtime collaborative board for focused teams.",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Flowboard", statusBarStyle: "default" },
};
export const viewport = { themeColor: "#176c52" };

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Apply the stored/OS theme before first paint: no light flash
            for dark-mode users on every load. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("flowboard-theme");if(t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.classList.add("dark")}catch(e){}`,
          }}
        />
      </head>
      <body>
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}

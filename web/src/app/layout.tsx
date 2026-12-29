import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/components/AuthProvider";
import { Navbar } from "@/components/Navbar";

export const metadata: Metadata = {
  title: "BeamDrop — Secure Nearby & Link File Sharing",
  description:
    "Encrypted peer-to-peer nearby file sharing with no sign-up, plus secure expiring link transfers with malware scanning.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased selection:bg-indigo-500/40 selection:text-white">
        <AuthProvider>
          <div className="min-h-screen flex flex-col">
            <Navbar />
            <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
              {children}
            </main>
            <footer className="border-t border-slate-800/70 py-5 text-center text-xs text-slate-500">
              BeamDrop — Direct WebRTC transfers are DTLS + AES-256-GCM encrypted and never stored online.
            </footer>
          </div>
        </AuthProvider>
      </body>
    </html>
  );
}

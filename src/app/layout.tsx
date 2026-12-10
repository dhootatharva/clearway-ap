import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Nav } from "@/components/Nav";
import { RoleSwitcher } from "@/components/RoleSwitcher";
import { getRole } from "@/lib/role";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Clearway AP",
  description: "Invoice processing for Northline Freight: from PDF to a reasoned decision.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const role = await getRole();
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <header className="border-b border-line bg-white">
          <div className="mx-auto flex max-w-[1400px] items-center gap-6 px-6 py-3">
            <Link href="/" className="flex items-baseline gap-2">
              <span className="text-lg font-semibold tracking-tight text-brand">Clearway AP</span>
              <span className="hidden text-xs text-muted sm:inline">Northline Freight</span>
            </Link>
            <Nav />
            <div className="ml-auto">
              <RoleSwitcher role={role} />
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-6 py-6">{children}</main>
        <footer className="border-t border-line bg-white px-6 py-3 text-center text-xs text-muted">
          Demonstration system. All vendors, purchase orders and invoices are invented test data.
        </footer>
      </body>
    </html>
  );
}

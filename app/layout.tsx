import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(
    "https://nexo-operacao-regional.trabalhosm1234.chatgpt.site",
  ),
  title: "Nexo Ops | Central de Operações",
  description:
    "Observabilidade e controle de filas para instâncias regionais de mensageria.",
  openGraph: {
    title: "Nexo Ops",
    description: "Operação regional com controle de filas e checkpoints.",
    images: ["/og.png"],
  },
  twitter: {
    card: "summary_large_image",
    title: "Nexo Ops",
    description: "Operação regional com controle de filas e checkpoints.",
    images: ["/og.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <head>
        <link rel="icon" href="/brand/nexo-mark-compact.png" />
        <link rel="apple-touch-icon" href="/brand/nexo-mark-compact.png" />
      </head>
      <body>{children}</body>
    </html>
  );
}

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { SplashScreen } from "../components/app-shell/SplashScreen";
import { OnboardingGate } from "../components/onboarding/OnboardingGate";
import { AppLockGate } from "../components/app-lock/AppLockGate";
import { AppShell } from "../components/app-shell/AppShell";
import { FiberNodeProvider } from "../lib/fiber-node/FiberNodeProvider";
import { ProfileProvider } from "../lib/profile/ProfileProvider";
import { ChargingSessionProvider } from "../lib/wallet-session/ChargingSessionProvider";
import { ServiceWorkerRegistration } from "../lib/pwa/ServiceWorkerRegistration";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChargeTap",
  description: "Pay for phone charging by the minute with your own Fiber wallet.",
  applicationName: "ChargeTap",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "ChargeTap", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#f5f5f7",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" crossOrigin="anonymous" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap" />
      </head>
      <body>
        <SplashScreen />
        <AppLockGate>
          <FiberNodeProvider>
            <ProfileProvider>
              <ChargingSessionProvider>
                <OnboardingGate>
                  <AppShell>{children}</AppShell>
                </OnboardingGate>
              </ChargingSessionProvider>
            </ProfileProvider>
          </FiberNodeProvider>
        </AppLockGate>
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}

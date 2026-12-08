"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

/**
 * How to put GIZER NBA on the home screen. Android and desktop Chrome offer an install prompt, which is shown only
 * when the browser has offered one; iOS has no prompt, so the steps are written out. Installing changes nothing
 * about what is stored: the app keeps no research, scores or prices on the phone.
 */
export function InstallGuide() {
  const [installed, setInstalled] = useState(false);
  const [offer, setOffer] = useState<InstallEvent | null>(null);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    setInstalled(standalone);
    const onOffer = (e: Event) => {
      e.preventDefault();
      setOffer(e as InstallEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setOffer(null);
    };
    window.addEventListener("beforeinstallprompt", onOffer);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onOffer);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed) {
    return (
      <p className="text-sm text-soft" data-testid="install-guide" data-state="installed">
        <span className="slot mr-2 text-ink">Installed</span>
        You are using the installed app.
      </p>
    );
  }
  return (
    <div className="max-w-[68ch] space-y-4 text-sm text-soft" data-testid="install-guide" data-state="browser">
      {offer && (
        <div>
          <Button
            variant="primary"
            onClick={async () => {
              await offer.prompt();
              const choice = await offer.userChoice;
              setResult(choice.outcome === "accepted" ? "Installing." : "Not installed. You can install later from the browser menu.");
              setOffer(null);
            }}
            data-testid="install-button"
          >
            Install GIZER NBA
          </Button>
        </div>
      )}
      {result && <p role="status">{result}</p>}
      <dl className="grid gap-y-3">
        <div>
          <dt className="font-bold text-ink">iPhone or iPad (Safari)</dt>
          <dd>Tap the Share button, then “Add to Home Screen”, then “Add”. Open GIZER NBA from the new icon.</dd>
        </div>
        <div>
          <dt className="font-bold text-ink">Android (Chrome)</dt>
          <dd>Open the browser menu, then “Install app” or “Add to Home screen”.</dd>
        </div>
      </dl>
      <p className="text-faint">
        The installed app opens full screen on Home and needs a connection: it keeps no scores, prices or research on the phone. With no connection it says so instead of showing old numbers.
      </p>
    </div>
  );
}

"use client";

import { InstallGuide } from "@/components/install-guide";
import { useQuery } from "@tanstack/react-query";
import { MetricsInline } from "@/components/metrics";
import { Badge } from "@/components/ui/badge";
import { Metric, PageHeader, Panel } from "@/components/ui/panel";
import { QueryView } from "@/components/ui/states";
import { api } from "@/lib/api";
import { DLink } from "@/lib/date";
import { EXTRA_PAGES } from "@/lib/nav";
import { OddsKeyPanel } from "@/components/odds-key";

export default function SettingsPage() {
  const q = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  return (
    <div className="space-y-9">
      <PageHeader title="Settings" sub="Server configuration. Most values are changed on the server; the owner can connect the free Odds API key here." />
      <QueryView query={q} rows={5}>
        {(d) => (
          <div className="grid gap-x-12 gap-y-9 lg:grid-cols-2">
            <Panel title="Environment">
              <dl className="grid grid-cols-2 gap-3">
                <Metric label="Environment">
                  <span className="num">{d.env}</span>
                </Metric>
                <Metric label="Timezone">
                  <span className="num">{d.timezone}</span>
                </Metric>
                <Metric label="Paper unit">
                  <span className="num">{String(d.paper_unit)}</span>
                </Metric>
                <Metric label="LLM assistance">
                  <Badge tone={d.llm_enabled ? "info" : "neutral"}>{d.llm_enabled ? "Enabled" : "Disabled"}</Badge>
                </Metric>
                <Metric label="Mode" className="col-span-2">
                  <Badge tone="warn">Research / paper testing only</Badge>
                </Metric>
              </dl>
            </Panel>
            <Panel title="Providers configured">
              {Object.keys(d.providers_configured).length === 0 ? (
                <p className="text-xs text-muted">No providers are listed.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {Object.entries(d.providers_configured).map(([name, ok]) => (
                    <li key={name} className="flex items-center justify-between py-1.5 text-sm">
                      <span className="text-soft">{name}</span>
                      <Badge tone={ok ? "accent" : "warn"}>{ok ? "Configured" : "Not configured"}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Risk policy" className="lg:col-span-2">
              <MetricsInline metrics={d.risk_policy} />
            </Panel>
          </div>
        )}
      </QueryView>
      <Panel title="Data providers">
        <OddsKeyPanel />
      </Panel>
      <Panel title="Install on your phone">
        <InstallGuide />
      </Panel>
      <Panel title="Operations and research tools">
        <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4">
          {EXTRA_PAGES.map((n) => (
            <li key={n.href}>
              <DLink href={n.href} className="link inline-flex min-h-[44px] items-center text-sm md:min-h-9">
                {n.label}
              </DLink>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { CloudwaysApp, SiteSummary } from "../../shared/types";
import { startHostingAction } from "../api";
import { ConfirmDialog, TaskRow, TaskStatus, useCloudwaysTask, useSiteApp } from "./CloudwaysTask";
import { HelpTip } from "./HelpTip";
import { Section } from "./Section";

const lines = (value: string) => value.split(/[\s,]+/).filter(Boolean);

/** The domains Cloudways serves a site at, for a site hosted there. */
export function CloudwaysDomains(props: { site: SiteSummary }) {
  const { app, features } = useSiteApp(props.site.id);
  if (!app || !features?.domains) return null;
  return <DomainForms key={app.id} site={props.site} app={app} />;
}

function DomainForms(props: { site: SiteSummary; app: CloudwaysApp }) {
  const { site, app } = props;
  const queryClient = useQueryClient();
  const reload = () => queryClient.invalidateQueries({ queryKey: ["hosting", site.id] });
  const [primary, setPrimary] = useState(app.primary);
  const [aliases, setAliases] = useState(app.aliases.join("\n"));
  const [confirming, setConfirming] = useState(false);
  const savePrimary = useCloudwaysTask(
    (domain: string) => startHostingAction(site.id, "domain", { domain }),
    reload,
  );
  const saveAliases = useCloudwaysTask(
    (next: string[]) => startHostingAction(site.id, "aliases", { aliases: next }),
    reload,
  );
  const busy = savePrimary.busy || saveAliases.busy;
  const domain = primary.trim().toLowerCase();

  return (
    <Section title="Domains on Cloudways">
      <div className="divide-y">
        <form
          className="space-y-2 p-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            setConfirming(true);
          }}
        >
          <label className="block space-y-1.5">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              Primary domain
              <HelpTip>Point the domain's DNS at the server's IP address first, or visitors cannot reach the site.</HelpTip>
            </span>
            <Input
              value={primary}
              onChange={(e) => setPrimary(e.target.value)}
              placeholder="www.example.com"
              spellCheck={false}
              autoCapitalize="none"
              required
            />
          </label>
          <Button type="submit" size="sm" variant="outline" loading={savePrimary.busy} disabled={busy || !domain || domain === app.primary}>
            Save primary domain
          </Button>
          <TaskStatus task={savePrimary} running="Changing the primary domain..." done="Primary domain changed." />
        </form>
        <form
          className="space-y-2 p-4"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            saveAliases.start(lines(aliases));
          }}
        >
          <label className="block space-y-1.5">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              Aliases
              <HelpTip>Other domains that open this site, one per line. Saving replaces the whole list on Cloudways.</HelpTip>
            </span>
            <Textarea
              value={aliases}
              onChange={(e) => setAliases(e.target.value)}
              placeholder="shop.example.com"
              rows={3}
              spellCheck={false}
              autoCapitalize="none"
            />
          </label>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            loading={saveAliases.busy}
            disabled={busy || lines(aliases).join("\n") === app.aliases.join("\n")}
          >
            Save aliases
          </Button>
          <TaskStatus task={saveAliases} running="Saving the aliases..." done="Aliases saved." />
        </form>
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Change the primary domain to ${domain}?`}
        button="Change domain"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          savePrimary.start(domain);
        }}
      >
        This changes the live site's address on Cloudways. If the domain's DNS does not point there yet, visitors lose the
        site until it does. KontrolWP keeps connecting at {site.url}, so keep that address working, for example as an
        alias.
      </ConfirmDialog>
    </Section>
  );
}

/** Install or renew the Let's Encrypt certificate of a site on Cloudways, under the certificate it serves. */
export function CloudwaysCertificate(props: { site: SiteSummary; issuer: string; onChanged: () => void }) {
  const { site } = props;
  const { app, features } = useSiteApp(site.id);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [domains, setDomains] = useState("");
  const changed = () => {
    queryClient.invalidateQueries({ queryKey: ["hosting", site.id] });
    props.onChanged();
  };
  const install = useCloudwaysTask(
    (input: { email: string; domains: string[] }) => startHostingAction(site.id, "certificate", input),
    changed,
  );
  const renew = useCloudwaysTask(() => startHostingAction(site.id, "certificate/renew"), changed);
  if (!app || !features?.certificates) return null;

  const renewable = !!app.certificate || /let'?s encrypt/i.test(props.issuer);
  const busy = install.busy || renew.busy;
  const showInstall = () => {
    setEmail(app.certificate?.email ?? "");
    const own = [app.primary, ...app.aliases].filter((domain) => domain && !domain.startsWith("*."));
    setDomains([...new Set(app.certificate?.wildcard ? own : (app.certificate?.domains ?? own))].join("\n"));
    setOpen(true);
  };

  return (
    <div className="border-t">
      <TaskRow
        title="Let's Encrypt on Cloudways"
        task={renew.busy || renew.state || renew.error ? renew : install}
        running={renew.busy ? "Renewing the certificate..." : "Installing the certificate..."}
        done={renew.state ? "Certificate renewed." : "Certificate installed. Cloudways renews it by itself."}
      >
        <div className="flex flex-wrap gap-2">
          {renewable && (
            <Button
              size="sm"
              variant="outline"
              loading={renew.busy}
              disabled={busy}
              onClick={() => {
                install.reset();
                renew.start();
              }}
            >
              Renew
            </Button>
          )}
          <Button size="sm" variant="outline" loading={install.busy} disabled={busy} onClick={showInstall}>
            Install new
          </Button>
        </div>
      </TaskRow>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <form
            className="space-y-4"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              setOpen(false);
              renew.reset();
              install.start({ email: email.trim(), domains: lines(domains) });
            }}
          >
            <DialogHeader>
              <DialogTitle>Install a Let's Encrypt certificate</DialogTitle>
              <DialogDescription>
                This replaces the certificate {site.name} has on Cloudways. Every domain must already point to the server.
              </DialogDescription>
            </DialogHeader>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Email address</span>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label className="block space-y-1.5">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                Domains
                <HelpTip>One per line, up to 100. Wildcard certificates need DNS records, so install those in Cloudways.</HelpTip>
              </span>
              <Textarea
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
                rows={3}
                spellCheck={false}
                autoCapitalize="none"
                required
              />
            </label>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">Install</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

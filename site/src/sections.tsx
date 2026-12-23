import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Input, Progress, Slider } from "glisse";
import ai from "../../assets/img/help-ai.webp";
import soft from "../../assets/img/help-soft.webp";
import hard from "../../assets/img/help-hard.webp";
import trackImg from "../../assets/img/help-track.webp";
import session from "../../assets/img/remote-session.webp";
import workshop from "../../assets/img/workshop-detail.webp";
import { go } from "./App";
import { Icon, Pane, PROBLEMS, Segmented, TEL, useEarly, useSite, type Problem } from "./lib";
import { useLive, useOffice, usePortal } from "./live";
import { buy, score, TOMAN, thousand, type Parts } from "./logic";

const JOBS: [string, number][] = [["software", 30], ["driver", 30], ["virus", 60], ["windows", 90], ["visit", 50]];
const LOWEST = Math.min(...JOBS.map(([, c]) => c));

function Online() {
  const { t } = useSite(), { presence } = useLive();
  return <>{!presence ? t("presence.sub.unknown") : presence.online > 0 ? t("presence.tile.online", { n: presence.online }) : t("presence.long.offline")}</>;
}
function OfficeNow({ or }: { or: string }) {
  const { t } = useSite(), now = useOffice();
  return <>{now ? `${t(now.title)} · ${t(now.sub, { day: now.day ? t(now.day) : "" })}` : or}</>;
}

export function Hero({ problem, pick, run }: { problem: Problem; pick: (p: Problem) => void; run: (text: string) => void }) {
  const { t, open } = useSite();
  const [ask, setAsk] = useState(""), [hint, setHint] = useState(false);
  useEarly("ask", setAsk);
  const submit = (e: FormEvent) => { e.preventDefault(); if (!ask.trim()) { setHint(true); return; } setHint(false); run(ask); };
  return (
    <section id="top" className="hero" aria-labelledby="h1">
      <div className="hero-copy">
        <p className="eyebrow">{t("hero.eyebrow")}</p>
        <h1 id="h1">{t("hero.title.line1")}<br /><em>{t("hero.title.line2")}</em> {t("hero.title.end")}</h1>
        <p className="lead">{t("hero.lead")}</p>
      </div>
      <form className="ask" method="dialog" onSubmit={submit} noValidate>{/* dialog: a press before the script does nothing, instead of reloading the page */}
        <label htmlFor="ask">{t("hero.ask.label")}</label>
        <div><Input id="ask" size="lg" icon={<Icon name="spark" />} placeholder={t("hero.ask.placeholder")} value={ask} onValueChange={(v) => { setAsk(v); setHint(false); }} aria-describedby="ask-hint" />
          <Button size="lg" type="submit" variant="filled">{t("hero.ask.button")}</Button></div>
        <p id="ask-hint" role="status">{hint && t("ai.hint.empty")}</p>
        <p className="from">{t("demo.from", { min: 15, credits: LOWEST, toman: LOWEST * TOMAN })}</p>
        <ul className="trust"><li><Icon name="shield" />{t("hero.trust.permission")}</li><li><Icon name="clock" /><OfficeNow or={t("hero.trust.office")} /></li><li><Icon name="user" /><Online /></li></ul>
      </form>
      <div className="stage">
        <div className="laptop" aria-hidden="true">
          <div className="lid"><div className={`scr scr-${problem}`} key={problem} dir="ltr">
            {problem === "bsod" && <><b>:(</b><p>Your PC ran into a problem and needs to restart.</p><p>20% complete</p><small>Stop code: CRITICAL_PROCESS_DIED</small></>}
            {problem === "slow" && <div className="cpu"><span>Disk</span><b>100%</b><i /><i /><i /><i /><i /><i /><i /><i /></div>}
            {problem === "wifi" && <Icon name="wifi" />}
            {problem === "fan" && <Icon name="fan" />}
          </div></div>
          <div className="base" />
        </div>
        <div className="chips" role="group" aria-label={t("hero.chips.label")}>
          {PROBLEMS.map((p) => <span key={p} className={`chip chip-${p}`}><Button size="lg" variant={p === problem ? "filled" : "glass"} aria-pressed={p === problem} onClick={() => { pick(p); setAsk(t(`hero.p.${p}.label`)); setHint(false); }}>{t(`hero.chip.${p}`)}</Button></span>)}
        </div>
        <div className="scan surface" aria-live="polite">
          <header><b>{t("hero.scan.result", { label: t(`hero.p.${problem}.label`) })}</b><span>{t("hero.scan.sample")}</span></header>
          <dl><dt><Icon name="check" />{t("hero.causes.title")}</dt><dd>{t(`hero.p.${problem}.causes`)}</dd><dt><Icon name="check" />{t("hero.self.title")}</dt><dd>{t(`hero.p.${problem}.self`)}</dd></dl>
          <button type="button" className="next" onClick={() => problem === "bsod" ? open("remote") : open("booking", problem === "slow" ? "ssd" : problem === "fan" ? "thermal" : undefined)}>{t(`hero.p.${problem}.next`)}<Icon name="arrow" /></button>
        </div>
      </div>
    </section>
  );
}

const WAYS = { ai: [ai, 5], soft: [soft, 6], hard: [hard, 5], track: [trackImg, 4] } as const;
type Way = keyof typeof WAYS;
export function Help() {
  const { t, open } = useSite();
  const [way, setWay] = useState<Way>("ai");
  const [img, count] = WAYS[way];
  const act = { ai: () => go("check"), soft: () => open("remote"), hard: () => open("booking"), track: () => open("track") }[way];
  return (
    <section id="help" aria-labelledby="h-help">
      <h2 id="h-help">{t("help.title")}</h2>
      <Segmented w={132} aria-label={t("help.tabs.aria")} value={way} onValueChange={(v) => setWay(v as Way)} items={(Object.keys(WAYS) as Way[]).map((w) => ({ value: w, label: t(`help.tab.${w}.title`) }))} />
      <div className="photo">
        <img key={img} loading="lazy" data-glisse-backdrop="" src={img} alt="" />
        <Pane>
          <p className="sub">{t(`help.tab.${way}.sub`)}</p>
          <h3>{t(way === "ai" ? "help.tab.ai.title" : `help.panel.${way}.title`)}</h3>
          <p>{t(`help.panel.${way}.p`)}</p>
          <ul className="ticks">{Array.from({ length: count }, (_, i) => <li key={i}><Icon name="check" />{t(`help.panel.${way}.li.${i + 1}`)}</li>)}</ul>
          <Button size="lg" variant="filled" onClick={act}>{t(`help.panel.${way}.button`)}</Button>
        </Pane>
      </div>
    </section>
  );
}

export interface Show { open: boolean; onOpenChange: (open: boolean) => void }
/** The two remote apps, only from their own sites. */
const APPS = { anydesk: "https://anydesk.com/en/all-platforms", dorsan: "https://dorsandesk.ir/" };
export const AppLink = ({ app, newtab, children }: { app: keyof typeof APPS; newtab: string; children: ReactNode }) =>
  <a href={APPS[app]} target="_blank" rel="noopener noreferrer">{children}<span className="sr"> {newtab}</span></a>;
const Apps = ({ k }: { k: "remote.fact.apps" | "faq.a3" }) => {
  const { t } = useSite();
  return <span className="apps">{(["anydesk", "dorsan"] as const).map((a) => <AppLink key={a} app={a} newtab={t(`${k}.${a}.newtab`)}>{t(`${k}.${a}`)}</AppLink>)}</span>;
};

export function Remote() {
  const { t, open } = useSite();
  return (
    <section id="remote" aria-labelledby="h-remote">
      <div className="split">
        <div className="photo tall">
          <img loading="lazy" data-glisse-backdrop="" src={session} alt="" />
          <Pane><b>{t("remote.fact.permission.title")}</b><p>{t("remote.fact.permission.text")}</p></Pane>
        </div>
        <div>
          <h2 id="h-remote">{t("remote.title")}</h2>
          <p className="lead">{t("remote.lead")}</p>
          <ol className="steps">{[1, 2, 3].map((i) => <li key={i}><div className="num surface" aria-hidden="true">{t(`remote.step${i}.num`)}</div><div><h3>{t(`remote.step${i}.title`)}</h3><p>{t(`remote.step${i}.text`)}</p></div></li>)}</ol>
          <Button size="lg" variant="filled" onClick={() => open("remote")}>{t("remote.intro.request")}</Button>
        </div>
      </div>
      <div className="folds facts">
        <div className="fold surface"><h3>{t("remote.fact.apps.title")}</h3><p>{t("remote.fact.apps.text")}</p><Apps k="remote.fact.apps" /></div>
        <div className="fold surface"><h3>{t("remote.fact.os.title")}</h3><p>{t("remote.fact.os.text")}</p></div>
      </div>
      <div className="folds">
        <div className="fold surface"><details><summary>{t("remote.notpossible.title")}</summary><p>{t("remote.notpossible.lead")}</p><ul>{[1, 2, 3, 4, 5, 6, 7].map((i) => <li key={i}>{t(`remote.notpossible.${i}`)}</li>)}</ul><Button size="lg" onClick={() => open("booking")}>{t("remote.notpossible.button")}</Button></details></div>
        <div className="fold surface"><details><summary>{t("remote.safety.title")}</summary><ul>{[1, 2, 3, 4, 5].map((i) => <li key={i}>{t(`remote.safety.${i}`)}</li>)}</ul></details></div>
      </div>
    </section>
  );
}

const CHOICES: [keyof Parts, string[]][] = [["cpu", ["low", "mid", "high"]], ["ram", ["low", "mid", "high"]], ["storage", ["hdd", "sata", "nvme"]]];
const SPEED: [string, number][] = [["hdd", 190], ["sata", 560], ["nvme", 7450], ["gen5", 14900]];
const RAM: [string, number][] = [["ddr3", 12.8], ["ddr4", 25.6], ["ddr5", 51.2]];   // GB/s on one 0-60 scale, as on the live page
export function Slow() {
  const { t } = useSite();
  const [tab, setTab] = useState("bottleneck"), [amt, setAmt] = useState("8"), [ddr, setDdr] = useState("ddr4");
  const [parts, setParts] = useState<Parts>({ cpu: "mid", ram: "mid", storage: "hdd" });
  const [value, weak] = score(parts);
  const better = weak === "balanced" ? null : score({ ...parts, [weak]: weak === "storage" ? "nvme" : "high" })[0];
  return (
    <section id="slow" aria-labelledby="h-slow">
      <h2 id="h-slow">{t("slow.title")}</h2>
      <Segmented w={128} aria-label={t("slow.tabs.aria")} value={tab} onValueChange={setTab} items={["bottleneck", "speed", "ram"].map((v) => ({ value: v, label: t(`slow.tab.${v}`) }))} />
      {tab === "bottleneck" ? <div className="bench">
        <div>
          <h3>{t("slow.bottleneck.title")}</h3><p>{t("slow.bottleneck.lead")}</p>
          {CHOICES.map(([part, ids]) => <div className="pick" key={part}>
            <b>{t(`slow.${part}.label`)}{weak === part && <span className="flag">{t("slow.bottleneck.badge")}</span>}</b>
            <Segmented w={112} aria-label={t(`slow.${part}.label`)} value={parts[part]} onValueChange={(v) => setParts({ ...parts, [part]: v })} items={ids.map((id) => ({ value: id, label: part === "ram" && id === "high" ? t("slow.ram.high").replace(/ (یا بیشتر|or more)/, "+") : t(`slow.${part}.${id}`) }))} />
          </div>)}
        </div>
        <div className="meter surface" aria-live="polite">
          <span>{t("sim.pill")}</span><strong>{t("unit.percent", { n: value })}</strong>
          <Progress aria-label={t("sim.pill")} value={value} max={100} />
          <h3>{t(`sim.${weak}.title`)}</h3><p>{t(`sim.${weak}.desc`)}</p>
          <p className="after">{better === null ? t("sim.upgrade.none") : <>{t("sim.upgrade.label")} <b>{t("unit.percent", { n: better })}</b></>}</p>
          <p className="fine">{t("slow.bottleneck.note1.title")}. {t("slow.bottleneck.note1.text")}</p>
        </div>
      </div> : tab === "speed" ? <div className="speed surface">
        <h3>{t("slow.speed.title")}</h3><p>{t("slow.speed.lead")}</p>
        <ul>{SPEED.map(([id, mb]) => <li key={id}><b>{t(`slow.bench.btn.${id}`)}</b><i><s style={{ width: `${Math.max(1.2, mb / 149)}%` }} /></i><span>{t(`bench.${id}.read`)}</span></li>)}</ul>
        <p className="fine">{t("slow.bench.note")}</p>
      </div> : <div className="speed surface">
        <h3>{t("slow.ram.title")}</h3><p>{t("slow.ram.lead")}</p>
        <b>{t("slow.ram.amt.head")}</b>
        <Segmented w={96} aria-label={t("slow.ram.amt.head")} value={amt} onValueChange={setAmt} items={["4", "8", "16", "32", "64"].map((v) => ({ value: v, label: t(`ram.amt.${v}`) }))} />
        <p aria-live="polite"><strong>{t(`ram.amt.${amt}.sub`)}:</strong> {t(`ram.amt.${amt}.text`)}</p>
        <b>{t("slow.ram.type.head")}</b>
        <Segmented w={96} aria-label={t("slow.ram.type.head")} value={ddr} onValueChange={setDdr} items={["ddr3", "ddr4", "ddr5"].map((v) => ({ value: v, label: <span className="latin">{v.toUpperCase()}</span> }))} />
        <ul>{RAM.filter(([id]) => id === ddr || id === "ddr3").reverse().map(([id, gb]) => <li key={id}><b className="latin">{id.toUpperCase()}</b><i><s style={{ width: `${gb / 0.6}%` }} /></i><span>{t(`ram.${id}.speed`)}</span></li>)}</ul>
        {ddr !== "ddr3" && <p><strong>{t(`ram.${ddr}.diff`)}</strong></p>}
        <p className="fine">{t("slow.ram.note")}</p>
      </div>}
    </section>
  );
}

const PLANS: [string, number, number][] = [["home", 300, 5], ["office", 900, 10]];
export function Plans() {
  const { t, n } = useSite(), portal = usePortal();
  const [credits, setCredits] = useState(120);
  useEarly("credits", (v) => setCredits(+v));
  const p = buy(credits);
  return (
    <section id="plans" aria-labelledby="h-plans">
      <h2 id="h-plans">{t("plans.title")}</h2>
      <p className="lead">{t("plans.lead.1")} {n(15)} {t("plans.lead.2")}</p>
      <p><b>{t("plans.rate.1")} {n(TOMAN)} {t("plans.rate.2")}</b> · {t("plans.offer")}</p>
      <div className="prices">
        <div className="calc surface">
          <h3>{t("plans.buy.title")}</h3>
          <p className="big">{n(p.toman)} <small>{t("unit.toman.word")}</small></p>
          <p className="after">{t("credit.cap.chip", { n: credits })}{p.off > 0 && <span className="flag good">{t("price.off", { n: p.off })}</span>}</p>
          <div dir="ltr"><Slider id="credits" aria-label={t("plans.buy.title")} aria-valuetext={t("credit.cap.chip", { n: credits })} min={30} max={1200} step={30} value={credits} onValueChange={setCredits} /></div>
          <div className="packs">{[60, 300, 900].map((c) => <Button key={c} size="lg" variant={credits === c ? "filled" : "glass"} aria-pressed={credits === c} onClick={() => setCredits(c)}>{t("credit.cap.chip", { n: c })}</Button>)}</div>
          <p className="fine">{t("plans.buy.note")}</p>
          {portal && <a className="cta" href={portal("/customer/credits")}>{t("plans.buy.link")}</a>}
        </div>
        <div className="jobs">
          <h3>{t("plans.jobs.title")}</h3>
          <table><thead><tr><th scope="col">{t("plans.jobs.col.job")}</th><th scope="col">{t("plans.jobs.col.credits")}</th><th scope="col">{t("plans.jobs.col.toman")}</th></tr></thead>
            <tbody>{JOBS.map(([id, c]) => <tr key={id}><th scope="row">{t(`plans.job.${id}`)}</th><td>{n(c)}</td><td>{n(c * TOMAN)}</td></tr>)}</tbody></table>
          <p className="fine">{t("plans.jobs.note")}</p>
        </div>
      </div>
      <h3 className="mid">{t("plans.monthly.title")}</h3>
      <div className="plans">{PLANS.map(([id, c, off]) => <div key={id} className="plan surface">
        <b>{t("plans.name", { name: t(`plans.${id}.name`) })}{id === "office" && <span className="flag">{t("plans.popular")}</span>}</b>
        <p className="big">{n(thousand(c * TOMAN * (100 - off) / 100))} <small>{t("plans.permonth")}</small></p>
        <ul className="ticks">{[t("plans.credits", { n: c, hours: c / 60 }), t(`plans.${id}.who`), t("plans.perk.free"), t("plans.perk.queue")].map((x) => <li key={x}><Icon name="check" />{x}</li>)}</ul>
        {portal && <a className="cta plain" href={portal(`/customer/credits?plan=${id}`)} aria-label={`${t("plans.buy.plan")}: ${t("plans.name", { name: t(`plans.${id}.name`) })}`}>{t("plans.buy.plan")}</a>}
      </div>)}</div>
      <p className="fine">{t("plans.monthly.note")}</p>
    </section>
  );
}

export function Office() {
  const { t, open } = useSite();
  const [where, setWhere] = useState("office");
  return (
    <section id="office" aria-labelledby="h-office">
      <h2 id="h-office">{t("office.title")}</h2>
      <Segmented w={164} aria-label={t("office.tabs.aria")} value={where} onValueChange={setWhere} items={["office", "visit"].map((v) => ({ value: v, label: t(`office.tab.${v}`) }))} />
      <div className="photo">
        <img loading="lazy" data-glisse-backdrop="" src={workshop} alt="" />
        <Pane>
          <h3>{t(`office.panel.${where}.title`)}</h3>
          <p>{t(where === "office" ? "office.panel.office.address" : "office.panel.visit.text")}</p>
          <p><b>{t(where === "office" ? "office.panel.office.hours" : "office.panel.visit.area")}</b></p>
          {where === "office" && <p><OfficeNow or={t("office.hours.text")} /></p>}
          <p className="call"><Icon name="phone" />{t("office.call.label")} <a href={TEL} dir="ltr">{t("office.call.number")}</a></p>
          <Button size="lg" variant="filled" onClick={() => open("booking")}>{t("office.book")}</Button>
          <p className="fine"><b>{t("office.warranty.title")}</b> {t("office.warranty.text")}</p>
        </Pane>
      </div>
    </section>
  );
}

const QA: [number, string][] = [[1, "ai"], [2, "remote"], [3, "remote"], [4, "remote"], [5, "repair"], [6, "repair"], [7, "repair"]];
export function Faq() {
  const { t, n, open } = useSite();
  const [cat, setCat] = useState("all");
  return (
    <section id="faq" aria-labelledby="h-faq">
      <h2 id="h-faq">{t("faq.title")}</h2>
      <Segmented w={124} aria-label={t("faq.filters.aria")} value={cat} onValueChange={setCat} items={["all", "remote", "ai", "repair"].map((v) => ({ value: v, label: t(`faq.filter.${v}`) }))} />
      <div className="qa surface">{QA.filter(([, c]) => cat === "all" || c === cat).map(([i]) => <details key={i}><summary>{t(`faq.q${i}`)}</summary>
        <p>{i === 4 ? `${t("faq.a4.1")} ${n(15)} ${t("faq.a4.2")}` : t(`faq.a${i}`)}</p>{i === 3 && <Apps k="faq.a3" />}</details>)}</div>
      <div className="band"><p><b>{t("faq.more.title")}</b> {t("faq.more.text")}</p><Button size="lg" onClick={() => open("chat")}>{t("faq.more.button")}</Button></div>
    </section>
  );
}

export function Footer() {
  const { t, open } = useSite(), portal = usePortal();
  return (
    <footer className="foot">
      <div className="band"><div><h2>{t("footer.band.title")}</h2><p>{t("footer.band.line")}</p></div>
        <div className="row"><Button size="lg" variant="filled" onClick={() => open("remote")}>{t("header.remote.long")}</Button><Button size="lg" onClick={() => go("check")}>{t("hero.ask.button")}</Button></div></div>
      <div className="cols">
        <div><b>{t("footer.brand")}</b><p>{t("footer.tagline")}</p></div>
        <nav aria-label={t("footer.links.aria")}><b>{t("footer.help.title")}</b>
          {([["check", "ai"], ["remote", "remote"], ["office", "repair"], ["faq", "faq"], ["plans", "plans"]] as const).map(([id, k]) => <a key={id} href={`#${id}`}>{t(`footer.${k}`)}</a>)}
          <button type="button" className="link" onClick={() => open("track")}>{t("footer.track")}</button>
          {portal && <a href={portal("/signup")}>{t("footer.join")}</a>}</nav>
        <div><b>{t("footer.office.title")}</b><p>{t("footer.address")}</p><p>{t("footer.hours")}</p></div>
        <div><b>{t("footer.phone.label")}</b><p><a href={TEL} dir="ltr">{t("footer.phone")}</a> {t("footer.fax.label")} <span dir="ltr">{t("footer.fax")}</span></p>
          <a className="up" href="#top">{t("footer.top.aria")}<Icon name="up" /></a></div>
      </div>
      <p className="fine">{t("footer.copyright")} · {t("footer.operator.lead")} {t("footer.operator.name")} · {t("demo.foot")} · <button type="button" className="link" onClick={() => open("consent")}>{t("footer.cookie.settings")}</button></p>
      <p className="fine legal-links">{(["privacy", "terms", "cookies"] as const).map((k) => <button key={k} type="button" className="link" onClick={() => open(k)}>{t(`legal.tab.${k}`)}</button>)}</p>
    </footer>
  );
}

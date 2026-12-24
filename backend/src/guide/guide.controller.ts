import { BadRequestException, Body, Controller, HttpCode, Post, ServiceUnavailableException, type OnModuleInit } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import { loadGuideSearch } from "./guide-search.js";

const MOST_WAITING = 4; // about half a second of work on the planned server; more would answer after the page has given up

@Controller("guide")
export class GuideController implements OnModuleInit {
  private model: Awaited<ReturnType<typeof loadGuideSearch>> | null = null;
  private waiting = 0;
  private last: Promise<unknown> = Promise.resolve();

  /** Off unless GUIDE_MODEL_DIR is set. A missing or broken model never stops the site: the page's own guide answers alone. */
  onModuleInit() {
    if (config.guideModelDir) loadGuideSearch(config.guideModelDir).then((m) => { this.model = m; }, (e) => console.error("guide model not loaded:", (e as Error).message));
  }

  /** Names the guide card for one question. The question is not stored and not logged. */
  @Post("search")
  @AllowAnonymous()
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async search(@Body() b: Record<string, unknown>) {
    const model = this.model;
    if (!model) throw new ServiceUnavailableException("GUIDE_SEARCH_OFF");
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text || text.length > 1000) throw new BadRequestException("FIELD_LENGTH:text");
    if (this.waiting >= MOST_WAITING) throw new ServiceUnavailableException("GUIDE_SEARCH_BUSY");
    this.waiting++;
    // one at a time, so a burst of questions cannot take both processor cores from the rest of the site for long
    const mine = this.last.then(() => model.search(text));
    this.last = mine.catch(() => {});
    try { return await mine; } finally { this.waiting--; }
  }
}

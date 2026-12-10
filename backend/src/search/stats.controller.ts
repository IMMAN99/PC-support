import { Controller, Get } from "@nestjs/common";
import { Can } from "../policy/can.decorator.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { searchStats } from "./metrics.js";

/** Process-local search statistics (spec Part S §15): counts and timings only, never query text. */
@Controller("admin/search-stats")
export class SearchStatsController {
  @Get()
  @Can("search.stats")
  @AdminOnly()
  stats() {
    return searchStats();
  }
}

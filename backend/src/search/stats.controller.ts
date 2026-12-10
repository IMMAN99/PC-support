import { Controller, Get } from "@nestjs/common";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { searchStats } from "./metrics.js";

/** Process-local search statistics (spec Part S §15): counts and timings only, never query text. */
@Controller("admin/search-stats")
export class SearchStatsController {
  @Get()
  @AdminOnly()
  stats() {
    return searchStats();
  }
}

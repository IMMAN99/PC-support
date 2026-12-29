-- Questions to the guide that a visitor agreed to have saved (claude/Poshtiban_PC_Guide_Questions_Design.md).
CREATE TABLE "guide_question" ("id" TEXT NOT NULL, "text" TEXT NOT NULL, "day" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "guide_question_pkey" PRIMARY KEY ("id"));
CREATE INDEX "guide_question_day_idx" ON "guide_question"("day");

CREATE INDEX "ai_voiceovers_script_idx" ON "ai_voiceovers" USING btree ("script_id");--> statement-breakpoint
CREATE INDEX "ai_voiceovers_asset_idx" ON "ai_voiceovers" USING btree ("asset_id");
import { MigrationInterface, QueryRunner } from "typeorm";

export class InitLucid1700000000000 implements MigrationInterface {
  name = "InitLucid1700000000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS dive (
        id varchar(40) PRIMARY KEY,
        state text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS decision (
        seq serial PRIMARY KEY,
        dive varchar(40) NOT NULL REFERENCES dive(id) ON DELETE RESTRICT,
        version integer NOT NULL,
        actor varchar(16) NOT NULL,
        key varchar(80) NOT NULL,
        command text NOT NULL,
        snapshot text NOT NULL,
        receipt text,
        "at" varchar(40) NOT NULL,
        UNIQUE(dive, version),
        UNIQUE(dive, key)
      );
      CREATE INDEX IF NOT EXISTS idx_decision_dive_version ON decision(dive, version DESC);
      CREATE TABLE IF NOT EXISTS seat_choice (
        uid varchar(120) PRIMARY KEY,
        dive varchar(40) NOT NULL REFERENCES dive(id) ON DELETE RESTRICT,
        beat integer NOT NULL,
        seat varchar(16) NOT NULL,
        bit integer NOT NULL CHECK (bit IN (0, 1)),
        version integer NOT NULL,
        key varchar(80) NOT NULL,
        "at" varchar(40) NOT NULL,
        UNIQUE(dive, beat, seat)
      );
      CREATE TABLE IF NOT EXISTS margin_note (
        uid varchar(120) PRIMARY KEY,
        dive varchar(40) NOT NULL REFERENCES dive(id) ON DELETE RESTRICT,
        actor varchar(16) NOT NULL,
        payload text NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_margin_note_dive ON margin_note(dive);
      CREATE TABLE IF NOT EXISTS dispatch (
        uid varchar(160) PRIMARY KEY,
        dive varchar(40) NOT NULL REFERENCES dive(id) ON DELETE RESTRICT,
        version integer NOT NULL,
        "interpretationSeq" integer NOT NULL DEFAULT 0,
        "projectionType" varchar(32) NOT NULL DEFAULT 'bulletin',
        sent boolean NOT NULL DEFAULT false,
        attempts integer NOT NULL DEFAULT 0,
        "nextRetryAt" text,
        quarantined boolean NOT NULL DEFAULT false,
        "lastError" text,
        traceparent text
      );
      CREATE INDEX IF NOT EXISTS idx_dispatch_pending ON dispatch(sent, "nextRetryAt") WHERE quarantined = false;
      CREATE TABLE IF NOT EXISTS bulletin (
        uid varchar(160) PRIMARY KEY,
        dive varchar(40) NOT NULL REFERENCES dive(id) ON DELETE RESTRICT,
        version integer NOT NULL,
        "interpretationSeq" integer NOT NULL DEFAULT 0,
        "projectionType" varchar(32) NOT NULL DEFAULT 'bulletin',
        summary text NOT NULL,
        "processedBy" text NOT NULL DEFAULT '',
        "processedAt" text NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_bulletin_dive_seq_ver ON bulletin(dive, "interpretationSeq", version);
      CREATE TABLE IF NOT EXISTS correction (
        uid varchar(120) PRIMARY KEY,
        dive varchar(40) NOT NULL REFERENCES dive(id) ON DELETE RESTRICT,
        seq integer NOT NULL,
        world varchar(4) NOT NULL,
        "fromBeat" integer NOT NULL,
        "toBeat" integer NOT NULL,
        tiles text NOT NULL,
        author varchar(16) NOT NULL,
        reason text NOT NULL,
        "acceptedAt" varchar(40) NOT NULL,
        UNIQUE(dive, seq),
        CHECK ("fromBeat" >= 1 AND "toBeat" > "fromBeat")
      );
      CREATE INDEX IF NOT EXISTS idx_correction_dive_seq ON correction(dive, seq);
      CREATE TABLE IF NOT EXISTS optimisation_job (
        id varchar(64) PRIMARY KEY,
        "atlasRevision" varchar(64) NOT NULL,
        channel varchar(16) NOT NULL,
        underwater boolean NOT NULL DEFAULT false,
        status varchar(16) NOT NULL DEFAULT 'queued',
        "fencingToken" integer NOT NULL DEFAULT 0,
        "leaseOwner" text,
        "leaseExpiresAt" text,
        "searchOrder" text NOT NULL DEFAULT 'lex-dfs-v1',
        explored integer NOT NULL DEFAULT 0,
        checkpoint text,
        result text,
        "createdAt" varchar(40) NOT NULL,
        "updatedAt" varchar(40) NOT NULL
      );
      CREATE TABLE IF NOT EXISTS atlas_revision (
        revision varchar(64) PRIMARY KEY,
        title text NOT NULL,
        "rawBytes" text NOT NULL,
        canonical text NOT NULL,
        "uploadedBy" varchar(32) NOT NULL,
        "createdAt" varchar(40) NOT NULL
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS atlas_revision;
      DROP TABLE IF EXISTS optimisation_job;
      DROP TABLE IF EXISTS correction;
      DROP TABLE IF EXISTS bulletin;
      DROP TABLE IF EXISTS dispatch;
      DROP TABLE IF EXISTS margin_note;
      DROP TABLE IF EXISTS seat_choice;
      DROP TABLE IF EXISTS decision;
      DROP TABLE IF EXISTS dive;
    `);
  }
}

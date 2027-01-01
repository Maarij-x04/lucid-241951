import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import {
  IsIn,
  IsString,
  Min,
  IsInt,
  Length,
  Matches,
  IsArray,
  ArrayMaxSize,
  IsOptional,
} from "class-validator";

export class Note {
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/) tag!: string;
  @IsInt() @Min(0) version!: number;
  @IsOptional() @IsInt() @Min(1) beat?: number;
  @IsString() @Length(1, 90) text!: string;
  @IsIn(["add", "remove"]) op!: "add" | "remove";
  @IsArray() @ArrayMaxSize(256) @IsString({ each: true }) seen!: string[];
}

@Entity("margin_note")
export class MarginNote {
  @PrimaryColumn() uid!: string;
  @Index()
  @Column()
  dive!: string;
  @Column() actor!: string;
  @Column("simple-json") payload!: Note;
}

@Entity("dispatch")
@Index(["sent", "nextRetryAt"])
export class Dispatch {
  @PrimaryColumn() uid!: string;
  @Index()
  @Column()
  dive!: string;
  @Column() version!: number;
  @Column({ default: 0 }) interpretationSeq!: number;
  @Column({ default: "bulletin" }) projectionType!: string;
  @Column({ default: false }) sent!: boolean;
  @Column({ default: 0 }) attempts!: number;
  @Column({ type: "text", nullable: true }) nextRetryAt!: string | null;
  @Column({ default: false }) quarantined!: boolean;
  @Column({ type: "text", nullable: true }) lastError!: string | null;
  @Column({ type: "text", nullable: true }) traceparent!: string | null;
}

@Entity("bulletin")
@Index(["dive", "interpretationSeq", "version"])
export class Bulletin {
  @PrimaryColumn() uid!: string;
  @Column() dive!: string;
  @Column() version!: number;
  @Column({ default: 0 }) interpretationSeq!: number;
  @Column({ default: "bulletin" }) projectionType!: string;
  @Column("simple-json") summary!: object;
  @Column({ type: "text", default: "" }) processedBy!: string;
  @Column({ type: "text", default: "" }) processedAt!: string;
}

@Entity("correction")
@Index(["dive", "seq"], { unique: true })
export class Correction {
  @PrimaryColumn() uid!: string;
  @Index()
  @Column()
  dive!: string;
  @Column() seq!: number;
  @Column() world!: string;
  @Column() fromBeat!: number;
  @Column() toBeat!: number;
  @Column("simple-json") tiles!: string[];
  @Column() author!: string;
  @Column() reason!: string;
  @Column() acceptedAt!: string;
}

@Entity("optimisation_job")
export class OptimisationJob {
  @PrimaryColumn() id!: string;
  @Column() atlasRevision!: string;
  @Column() channel!: string;
  @Column({ default: false }) underwater!: boolean;
  @Column({ default: "queued" }) status!: string;
  @Column({ default: 0 }) fencingToken!: number;
  @Column({ type: "text", nullable: true }) leaseOwner!: string | null;
  @Column({ type: "text", nullable: true }) leaseExpiresAt!: string | null;
  @Column({ type: "text", default: "lex-dfs-v1" }) searchOrder!: string;
  @Column({ type: "integer", default: 0 }) explored!: number;
  @Column({ type: "simple-json", nullable: true }) checkpoint!: object | null;
  @Column({ type: "simple-json", nullable: true }) result!: object | null;
  @Column() createdAt!: string;
  @Column() updatedAt!: string;
}

@Entity("atlas_revision")
export class AtlasRevisionEntity {
  @PrimaryColumn() revision!: string;
  @Column() title!: string;
  @Column("text") rawBytes!: string;
  @Column("text") canonical!: string;
  @Column() uploadedBy!: string;
  @Column() createdAt!: string;
}

export interface VisibleAnnotation {
  key: string;
  beat: number;
  text: string;
  tags: string[];
  authors: string[];
  latestVersion: number;
  tag: string;
  version: number;
}

export function annotationKey(note: Note): string {
  const beat = note.beat ?? note.version;
  return `${beat}\u0000${note.text.trim()}`;
}

export function mergeOrSet(
  records: { actor: string; payload: Note }[],
): VisibleAnnotation[] {
  const addTagsByKey = new Map<
    string,
    Map<string, { actor: string; version: number; beat: number; text: string }>
  >();
  const removedTags = new Set<string>();

  for (const rec of records) {
    const n = rec.payload;
    const trimmed = n.text.trim();
    if (!trimmed) continue;
    if (n.op === "add") {
      const k = annotationKey(n);
      let tagMap = addTagsByKey.get(k);
      if (!tagMap) {
        tagMap = new Map();
        addTagsByKey.set(k, tagMap);
      }
      if (!tagMap.has(n.tag)) {
        tagMap.set(n.tag, {
          actor: rec.actor,
          version: n.version,
          beat: n.beat ?? n.version,
          text: trimmed,
        });
      }
    } else if (n.op === "remove") {
      for (const t of n.seen) {
        removedTags.add(t);
      }
    }
  }

  const out: VisibleAnnotation[] = [];
  for (const [key, tagMap] of addTagsByKey.entries()) {
    const surviving: {
      tag: string;
      actor: string;
      version: number;
      beat: number;
      text: string;
    }[] = [];
    for (const [tag, meta] of tagMap.entries()) {
      if (!removedTags.has(tag)) surviving.push({ tag, ...meta });
    }
    if (surviving.length > 0) {
      surviving.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
      const authors = [...new Set(surviving.map((s) => s.actor))].sort();
      const latestVersion = Math.max(...surviving.map((s) => s.version));
      out.push({
        key,
        beat: surviving[0].beat,
        text: surviving[0].text,
        tags: surviving.map((s) => s.tag),
        authors,
        latestVersion,
        tag: surviving[0].tag,
        version: latestVersion,
      });
    }
  }

  out.sort(
    (a, b) =>
      a.beat - b.beat || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0),
  );
  return out;
}

export function visible(notes: Note[]): VisibleAnnotation[] {
  return mergeOrSet(notes.map((payload) => ({ actor: "unknown", payload })));
}

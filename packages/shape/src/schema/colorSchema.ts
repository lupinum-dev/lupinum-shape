import { Schema } from "effect";

export const HexColorSchema = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));

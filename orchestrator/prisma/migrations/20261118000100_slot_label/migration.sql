-- Name the client gives a slot ("33A AGAFARMA"). Nullable: existing slots keep showing as before.
ALTER TABLE "Instance" ADD COLUMN "slotLabel" VARCHAR(40);

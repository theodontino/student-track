CREATE TABLE BankSourceRecord(materialId TEXT PRIMARY KEY NOT NULL,originalJson TEXT NOT NULL);
CREATE TABLE BankIntake(id TEXT PRIMARY KEY NOT NULL,materialId TEXT NOT NULL,fingerprint TEXT NOT NULL,originalJson TEXT NOT NULL,imagesJson TEXT NOT NULL,issues TEXT NOT NULL,questionId TEXT,draft TEXT,revision INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX BankIntake_questionId_key ON BankIntake(questionId);
CREATE UNIQUE INDEX BankIntake_materialId_fingerprint_key ON BankIntake(materialId,fingerprint);
CREATE INDEX BankIntake_questionId_materialId_idx ON BankIntake(questionId,materialId);

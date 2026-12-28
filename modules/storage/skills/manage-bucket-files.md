---
name: manage-bucket-files
description: Finds, uploads and deletes files in Cloudflare R2 buckets, and says how large a bucket is and whether the public can read it.
---

# Files in R2 buckets

## Look

- `@rightplace/cloudflare-storage.listBuckets {}` names the buckets. `listBucketFacts { "buckets": ["…"] }` (1 to 10) adds size, number of files, public addresses and what is deleted by itself.
- `listObjects { "bucket": "…", "prefix": "2026/" }` shows one folder: `objects`, `folders`, and a `cursor` when there is more. There is no search through a whole bucket: go
  folder by folder, and say so when a bucket is too large for that.
- A bucket with an address of kind `domain`, or a ready one of kind `trial` (r2.dev), can be read by everybody who knows a file's name: address + `/` + key.

## Upload

`@rightplace/cloudflare-core.uploadR2File { "bucket": "…", "key": "2026/12/note.txt", "text": "…" }`, or `base64` for a file that is not text, up to 5 MB.

- Read a local file yourself and send it through stdin, so that it does not stand in the command: `rprp call … --args -`.
- A file already at that key is refused. Send `"replace": true` only when the person wants it replaced; the old content is lost.
- In a bucket with a public address everybody can read what you upload. Say so before you send anything that looks private.
- Larger files: the person drops them on the bucket's page.

## Delete

`@rightplace/cloudflare-storage.deleteObjects { "bucket": "…", "keys": ["…"] }`, 1 to 100 full keys.

1. List what is meant first. For "old files" ask for or state the rule ("not changed since June") and apply it to `modified`.
2. Tell the person how many files and how much, with a few names, before you call.
3. They see every name in RightPlace and approve. Nothing brings a deleted file back. Look at `failed` in the answer.

A whole bucket is another thing: `deleteBucket` works only when the bucket is empty and the person has switched on Deletion in the Applet's settings. Never switch it on for them unasked.

There is no renaming or moving. Do not imitate it by deleting and uploading unless the person agreed to that.

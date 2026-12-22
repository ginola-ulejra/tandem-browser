#!/usr/bin/env bash
# Ulejra desktop downloads on AWS: a private S3 bucket behind CloudFront, in the Ulejra root account.
#
#   scripts/release-aws.sh setup                 bucket + CloudFront (once)
#   scripts/release-aws.sh domain <host>         optional custom domain, e.g. download.ulejra.org (run twice)
#   scripts/release-aws.sh publish [version]     upload release/ulejra-<version>-* (default: package.json version)
#   scripts/release-aws.sh status                what is online
#
# Every step only prints what it would do; add --apply to do it. publish refuses an unsigned Windows
# exe unless --allow-unsigned, and never overwrites a published file with different bytes unless
# --replace (published versions are cached by CloudFront for a year).
#
# Layout in the bucket (served at https://<cloudfront or custom domain>/):
#   releases/<version>/ulejra-<version>-arm64.dmg | -arm64.zip | -x64-setup.exe | -x64-portable.exe
#   releases/<version>/SHA256SUMS
#   latest/ulejra-mac-arm64.dmg, latest/ulejra-windows-x64-setup.exe, latest/ulejra-windows-x64-portable.exe
#   releases.json, index.html                        download page, rebuilt on every publish
#
# Env: ULEJRA_RELEASE_PROFILE (default ulejra-root), ULEJRA_RELEASE_REGION (default eu-north-1).
set -euo pipefail

PROFILE="${ULEJRA_RELEASE_PROFILE:-ulejra-root}"
REGION="${ULEJRA_RELEASE_REGION:-eu-north-1}"
NAME=ulejra-desktop-releases
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RELEASE_DIR="$ROOT/release"
CACHING_OPTIMIZED=658327ea-f89d-4fab-a63d-7e88639e58f6   # managed cache policy, honours Cache-Control
SECURITY_HEADERS=67f7725c-6f97-4210-82d7-5512b31e9d03    # managed response headers policy (HSTS, nosniff)
export AWS_PAGER=""

APPLY=0; ALLOW_UNSIGNED=0; REPLACE=0; ARGS=()
for a in "$@"; do
  case "$a" in
    --apply) APPLY=1 ;;
    --allow-unsigned) ALLOW_UNSIGNED=1 ;;
    --replace) REPLACE=1 ;;
    *) ARGS+=("$a") ;;
  esac
done
STEP="${ARGS[0]:-}"

aws_() { aws --profile "$PROFILE" --region "$REGION" "$@"; }
say() { printf '%s\n' "$*"; }
die() { printf '!! %s\n' "$*" >&2; exit 1; }
run() {  # run <description> <command…>: print, and execute only with --apply
  local d="$1"; shift
  printf '+ %s\n' "$d"
  if [ "$APPLY" = 1 ]; then "$@"; fi
}

ACCOUNT="$(aws_ sts get-caller-identity --query Account --output text)" || die "no AWS access with profile $PROFILE"
BUCKET="$NAME-$ACCOUNT"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

dist_id() {
  aws_ cloudfront list-distributions \
    --query "DistributionList.Items[?Comment=='$NAME'].Id | [0]" --output text 2>/dev/null | grep -v '^None$' || true
}
dist_domain() { aws_ cloudfront get-distribution --id "$1" --query Distribution.DomainName --output text; }
bucket_exists() { aws_ s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; }

# ---------------------------------------------------------------- setup
step_setup() {
  say "# account $ACCOUNT ($PROFILE), bucket $BUCKET in $REGION, private; CloudFront reads it via OAC"
  if bucket_exists; then
    say "  bucket exists"
  else
    run "aws s3api create-bucket --bucket $BUCKET (private, SSE-S3, unfinished uploads removed after 1 day)" \
      aws_ s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration "LocationConstraint=$REGION"
    run "  block public access" aws_ s3api put-public-access-block --bucket "$BUCKET" \
      --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
    run "  default encryption" aws_ s3api put-bucket-encryption --bucket "$BUCKET" \
      --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
    run "  lifecycle" aws_ s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" \
      --lifecycle-configuration '{"Rules":[{"ID":"abort-multipart","Status":"Enabled","Filter":{},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":1}}]}'
  fi

  local oac
  oac="$(aws_ cloudfront list-origin-access-controls \
    --query "OriginAccessControlList.Items[?Name=='$NAME'].Id | [0]" --output text 2>/dev/null | grep -v '^None$' || true)"
  if [ -n "$oac" ]; then
    say "  origin access control $oac exists"
  else
    run "aws cloudfront create-origin-access-control --name $NAME (sigv4, s3)" true
    if [ "$APPLY" = 1 ]; then
      oac="$(aws_ cloudfront create-origin-access-control --origin-access-control-config \
        "Name=$NAME,Description=Ulejra desktop downloads,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3" \
        --query OriginAccessControl.Id --output text)"
      say "  $oac"
    else
      oac="<oac-id>"
    fi
  fi

  local id
  id="$(dist_id)"
  if [ -n "$id" ]; then
    say "  CloudFront distribution $id exists: https://$(dist_domain "$id")/"
  else
    local cfg
    cfg="$(cat <<EOF
{"CallerReference":"$NAME-$(date +%s)","Comment":"$NAME","Enabled":true,
 "DefaultRootObject":"index.html","PriceClass":"PriceClass_200","HttpVersion":"http2and3","IsIPV6Enabled":true,
 "Origins":{"Quantity":1,"Items":[{"Id":"s3","DomainName":"$BUCKET.s3.$REGION.amazonaws.com",
   "S3OriginConfig":{"OriginAccessIdentity":""},"OriginAccessControlId":"$oac"}]},
 "DefaultCacheBehavior":{"TargetOriginId":"s3","ViewerProtocolPolicy":"redirect-to-https",
   "CachePolicyId":"$CACHING_OPTIMIZED","ResponseHeadersPolicyId":"$SECURITY_HEADERS","Compress":true,
   "AllowedMethods":{"Quantity":2,"Items":["GET","HEAD"],"CachedMethods":{"Quantity":2,"Items":["GET","HEAD"]}}}}
EOF
)"
    run "aws cloudfront create-distribution (origin $BUCKET via OAC, HTTPS only, PriceClass_200 = Europe, Americas, Asia incl. Indonesia/Pakistan)" true
    if [ "$APPLY" = 1 ]; then
      id="$(aws_ cloudfront create-distribution --distribution-config "$cfg" --query Distribution.Id --output text)"
      say "  $id: https://$(dist_domain "$id")/ (needs ±5 min to deploy)"
    else
      id="<distribution-id>"
    fi
  fi

  local policy
  policy="$(cat <<EOF
{"Version":"2012-10-17","Statement":[{"Sid":"CloudFrontReadsDownloads","Effect":"Allow",
 "Principal":{"Service":"cloudfront.amazonaws.com"},"Action":"s3:GetObject","Resource":"arn:aws:s3:::$BUCKET/*",
 "Condition":{"StringEquals":{"AWS:SourceArn":"arn:aws:cloudfront::$ACCOUNT:distribution/$id"}}}]}
EOF
)"
  run "aws s3api put-bucket-policy: only distribution $id may read the bucket" \
    aws_ s3api put-bucket-policy --bucket "$BUCKET" --policy "$policy"
  say "# next: scripts/release-aws.sh publish (dry run), then with --apply"
}

# ---------------------------------------------------------------- domain
step_domain() {
  local host="${ARGS[1]:-}"
  [ -n "$host" ] || die "usage: scripts/release-aws.sh domain <host> [--apply], e.g. download.ulejra.org"
  local id; id="$(dist_id)"; [ -n "$id" ] || die "run setup first"
  local acm=(aws --profile "$PROFILE" --region us-east-1 acm)   # CloudFront only takes certificates from us-east-1
  local arn
  arn="$("${acm[@]}" list-certificates --query "CertificateSummaryList[?DomainName=='$host'].CertificateArn | [0]" \
    --output text | grep -v '^None$' || true)"
  if [ -z "$arn" ]; then
    run "aws acm request-certificate --domain-name $host --validation-method DNS (us-east-1)" true
    [ "$APPLY" = 1 ] || { say "# then add the validation CNAME it prints in Cloudflare and run this step again"; return; }
    arn="$("${acm[@]}" request-certificate --domain-name "$host" --validation-method DNS \
      --idempotency-token uln$(date +%s) --query CertificateArn --output text)"
    sleep 10
  fi
  local status
  status="$("${acm[@]}" describe-certificate --certificate-arn "$arn" --query Certificate.Status --output text)"
  say "# certificate $arn: $status"
  if [ "$status" != ISSUED ]; then
    say "# add this record in Cloudflare (DNS → Add record, Proxy status: DNS only), then run this step again:"
    "${acm[@]}" describe-certificate --certificate-arn "$arn" \
      --query 'Certificate.DomainValidationOptions[0].ResourceRecord.[Type,Name,Value]' --output text \
      | awk '{printf "  %s  %s  →  %s\n", $1, $2, $3}'
    return
  fi
  local tmp="$WORK"
  aws_ cloudfront get-distribution-config --id "$id" --output json > "$tmp/cfg.json"
  python3 - "$tmp/cfg.json" "$host" "$arn" > "$tmp/new.json" <<'EOF'
import json, sys
src, host, arn = sys.argv[1:]
c = json.load(open(src))["DistributionConfig"]
items = sorted(set(c.get("Aliases", {}).get("Items", []) + [host]))
c["Aliases"] = {"Quantity": len(items), "Items": items}
c["ViewerCertificate"] = {"ACMCertificateArn": arn, "SSLSupportMethod": "sni-only",
                          "MinimumProtocolVersion": "TLSv1.2_2021", "Certificate": arn, "CertificateSource": "acm"}
print(json.dumps(c))
EOF
  local etag; etag="$(aws_ cloudfront get-distribution-config --id "$id" --query ETag --output text)"
  run "aws cloudfront update-distribution --id $id: alias $host, certificate $arn" \
    aws_ cloudfront update-distribution --id "$id" --if-match "$etag" --distribution-config "file://$tmp/new.json" \
      --query Distribution.Status --output text
  say "# in Cloudflare: CNAME ${host%%.*} → $(dist_domain "$id")  (Proxy status: DNS only; Cloudflare must not proxy 200 MB files)"
}

# ---------------------------------------------------------------- publish
exe_signed() {  # 1 when the PE file carries an Authenticode signature
  python3 - "$1" <<'EOF'
import struct, sys
d = open(sys.argv[1], "rb").read(4096)
pe = struct.unpack_from("<I", d, 0x3C)[0]
opt = pe + 24
off = opt + (96 if struct.unpack_from("<H", d, opt)[0] == 0x10B else 112) + 4 * 8
print(1 if struct.unpack_from("<II", d, off)[1] > 0 else 0)
EOF
}

step_publish() {
  local v="${ARGS[1]:-}"
  [ -n "$v" ] || v="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["version"])' "$ROOT/package.json")"
  local id; id="$(dist_id)"
  [ -n "$id" ] || [ "$APPLY" = 0 ] || die "run setup --apply first"
  local have_bucket=0; bucket_exists && have_bucket=1

  say "# version $v from $RELEASE_DIR → s3://$BUCKET/releases/$v/"
  local files=() f
  for f in "ulejra-$v-arm64.dmg" "ulejra-$v-arm64.zip" "ulejra-$v-x64-setup.exe" "ulejra-$v-x64-portable.exe"; do
    [ -f "$RELEASE_DIR/$f" ] && files+=("$f")
  done
  [ "${#files[@]}" -gt 0 ] || die "no release/ulejra-$v-* files: build first (npm run build for macOS, npm run dist:win:release for Windows)"

  local invalidate=() sums="" name sha signed ctype key remote
  for name in "${files[@]}"; do
    f="$RELEASE_DIR/$name"
    sha="$(shasum -a 256 "$f" | awk '{print $1}')"
    signed=""
    case "$name" in
      *.exe)
        ctype=application/vnd.microsoft.portable-executable
        if [ "$(exe_signed "$f")" = 1 ]; then signed=yes; else
          signed=no
          [ "$ALLOW_UNSIGNED" = 1 ] || die "$name is not code-signed (build with npm run dist:win:release, or pass --allow-unsigned)"
        fi ;;
      *.dmg)
        ctype=application/x-apple-diskimage
        if xcrun stapler validate "$f" >/dev/null 2>&1; then signed=yes; else signed=no; fi ;;
      *.zip) ctype=application/zip ;;
    esac
    key="releases/$v/$name"
    remote=""
    [ "$have_bucket" = 1 ] && remote="$(aws_ s3api head-object --bucket "$BUCKET" --key "$key" \
      --query Metadata.sha256 --output text 2>/dev/null || true)"
    sums="$sums$sha  $name"$'\n'
    if [ "$remote" = "$sha" ]; then
      say "  $name already online (same SHA-256)"; continue
    fi
    if [ -n "$remote" ] && [ "$remote" != None ]; then
      [ "$REPLACE" = 1 ] || die "$key is online with other bytes (sha256 $remote); a version is immutable. Bump the version, or pass --replace"
      invalidate+=("/$key")
    fi
    run "upload $name ($(du -h "$f" | awk '{print $1}'), sha256 ${sha:0:16}…${signed:+, signed $signed})" \
      aws_ s3 cp "$f" "s3://$BUCKET/$key" --only-show-errors --content-type "$ctype" \
        --content-disposition "attachment; filename=\"$name\"" --cache-control "public, max-age=31536000, immutable" \
        --metadata "sha256=$sha${signed:+,signed=$signed}"
  done

  # SHA256SUMS from every file of this version that is online (a version may be published per platform)
  local tmp="$WORK"
  if [ "$have_bucket" = 1 ]; then
    for key in $(aws_ s3api list-objects-v2 --bucket "$BUCKET" --prefix "releases/$v/ulejra-" \
        --query 'Contents[].Key' --output text 2>/dev/null | tr '\t' '\n' | grep -v '^None$' || true); do
      name="${key##*/}"
      printf '%s' "$sums" | grep -q "  $name\$" && continue
      sha="$(aws_ s3api head-object --bucket "$BUCKET" --key "$key" --query Metadata.sha256 --output text)"
      sums="$sums$sha  $name"$'\n'
    done
  fi
  printf '%s' "$sums" | sort -k2 > "$tmp/SHA256SUMS"
  run "upload releases/$v/SHA256SUMS ($(wc -l < "$tmp/SHA256SUMS" | tr -d ' ') files)" \
    aws_ s3 cp "$tmp/SHA256SUMS" "s3://$BUCKET/releases/$v/SHA256SUMS" --only-show-errors \
      --content-type "text/plain; charset=utf-8" --cache-control "public, max-age=300"
  invalidate+=("/releases/$v/SHA256SUMS")

  if [ "$APPLY" = 0 ]; then
    say "# then: latest/ copies, releases.json and index.html rebuilt from what is online, CloudFront invalidation"
    return
  fi

  # Manifest from the bucket: every version, the newest one per download becomes latest/.
  aws_ s3api list-objects-v2 --bucket "$BUCKET" --prefix releases/ --output json > "$tmp/list.json"
  : > "$tmp/meta.tsv"
  for key in $(python3 -c 'import json,sys;[print(o["Key"]) for o in json.load(open(sys.argv[1])).get("Contents",[]) if o["Key"].split("/")[-1].startswith("ulejra-")]' "$tmp/list.json"); do
    printf '%s\t%s\n' "$key" "$(aws_ s3api head-object --bucket "$BUCKET" --key "$key" \
      --query '[Metadata.sha256,Metadata.signed]' --output text)" >> "$tmp/meta.tsv"
  done
  python3 - "$tmp/list.json" "$tmp/meta.tsv" > "$tmp/releases.json" <<'EOF'
import json, re, sys, datetime
objs = {o["Key"]: o for o in json.load(open(sys.argv[1])).get("Contents", [])}
meta = {}
for line in open(sys.argv[2]):
    k, sha, signed = (line.rstrip("\n").split("\t") + ["", ""])[:3]
    meta[k] = (sha, "" if signed == "None" else signed)
KINDS = [("mac-dmg", "-arm64.dmg", "ulejra-mac-arm64.dmg"), ("mac-zip", "-arm64.zip", None),
         ("win-setup", "-x64-setup.exe", "ulejra-windows-x64-setup.exe"),
         ("win-portable", "-x64-portable.exe", "ulejra-windows-x64-portable.exe")]
def vkey(v): return [int(x) if x.isdigit() else x for x in re.split(r"[.\-]", v)]
versions = {}
for key, (sha, signed) in meta.items():
    v, name = key.split("/")[1:3]
    kind = next((k for k, suf, _ in KINDS if name == f"ulejra-{v}{suf}"), None)
    if not kind: continue
    o = objs[key]
    versions.setdefault(v, {})[kind] = {"name": name, "url": "/" + key, "size": o["Size"], "sha256": sha,
                                       "signed": signed, "published": o["LastModified"]}
ordered = sorted(versions, key=vkey, reverse=True)
latest = {}
for kind, _, alias in KINDS:
    v = next((v for v in ordered if kind in versions[v]), None)
    if v: latest[kind] = dict(versions[v][kind], version=v, alias=f"/latest/{alias}" if alias else None)
print(json.dumps({"generated": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                  "latest": latest,
                  "versions": [{"version": v, "files": versions[v]} for v in ordered]}, indent=1))
EOF

  # latest/ aliases: server-side copies (no re-upload), short cache, the versioned name on save
  local alias src asha
  while IFS=$'\t' read -r alias src sha name; do
    asha="$(aws_ s3api head-object --bucket "$BUCKET" --key "${alias#/}" --query Metadata.sha256 --output text 2>/dev/null || true)"
    if [ "$asha" = "$sha" ]; then say "  $alias is current"; continue; fi
    run "copy ${src#/} → ${alias#/}" aws_ s3api copy-object --bucket "$BUCKET" --key "${alias#/}" \
      --copy-source "$BUCKET$src" --metadata-directive REPLACE --metadata "sha256=$sha" \
      --content-type "$(aws_ s3api head-object --bucket "$BUCKET" --key "${src#/}" --query ContentType --output text)" \
      --content-disposition "attachment; filename=\"$name\"" --cache-control "public, max-age=300" \
      --query CopyObjectResult.LastModified --output text
    invalidate+=("$alias")
  done < <(python3 -c '
import json,sys
for k,f in json.load(open(sys.argv[1]))["latest"].items():
    if f.get("alias"): print("\t".join([f["alias"], f["url"], f["sha256"], f["name"]]))' "$tmp/releases.json")

  python3 "$ROOT/scripts/release-aws-page.py" "$tmp/releases.json" > "$tmp/index.html"
  run "upload releases.json + index.html" true
  aws_ s3 cp "$tmp/releases.json" "s3://$BUCKET/releases.json" --only-show-errors \
    --content-type "application/json" --cache-control "public, max-age=300"
  aws_ s3 cp "$tmp/index.html" "s3://$BUCKET/index.html" --only-show-errors \
    --content-type "text/html; charset=utf-8" --cache-control "public, max-age=300"
  invalidate+=("/" "/index.html" "/releases.json")

  run "aws cloudfront create-invalidation (${#invalidate[@]} paths)" aws_ cloudfront create-invalidation \
    --distribution-id "$id" --paths "${invalidate[@]}" --query Invalidation.Status --output text
  local d; d="$(dist_domain "$id")"
  say "# online: https://$d/  (latest: https://$d/latest/ulejra-mac-arm64.dmg, https://$d/latest/ulejra-windows-x64-setup.exe)"
}

# ---------------------------------------------------------------- status
step_status() {
  local id; id="$(dist_id)"
  if [ -z "$id" ]; then say "# no distribution yet: run setup"; return; fi
  aws_ cloudfront get-distribution --id "$id" \
    --query 'Distribution.[Id,Status,DomainName,join(`,`,DistributionConfig.Aliases.Items || `[]`)]' --output text
  bucket_exists || return 0
  aws_ s3 ls "s3://$BUCKET/" --recursive --human-readable | grep -v '/$' || true
}

case "$STEP" in
  setup) step_setup ;;
  domain) step_domain ;;
  publish) step_publish ;;
  status) step_status ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac

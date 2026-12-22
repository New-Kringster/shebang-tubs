#!/bin/sh
# The hosted console and tubd's own head use the same editor. Change its
# sources in shebang-services/web/mesh, then run this script with that checkout.
set -eu
src=${1:?give the shebang-services checkout}/web/mesh
dst=$(dirname "$0")/../tubd/web/mesh
mkdir -p "$dst"
cp "$src"/vlan.js "$src"/map.js "$src"/ui.js "$src"/mesh.js "$src"/favicon.svg "$dst/"
sed 's|/mesh/fonts/|/fonts/|g' "$src/mesh.css" > "$dst/mesh.css"
sed -e 's/<html lang="en">/<html lang="en" data-tubd>/' \
    -e 's|<title>shebang mesh</title>|<title>Network center · Tubs</title>|' \
    -e 's|/mesh/favicon.svg|/favicon.svg|' \
    -e '/href="\/mesh\/mesh.css"/a\
<link rel="stylesheet" href="/mesh/tide.css">' "$src/index.html" > "$dst/index.html"

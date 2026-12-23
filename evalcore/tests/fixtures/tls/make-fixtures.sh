#!/bin/sh
# Makes the test certificates for tests/tlsProbe.test.js and the other TLS tests.
# They are only for tests: the private keys here protect nothing. The finished files are in the repository, so nobody needs
# OpenSSL to run the tests. Run this script only to make the files again (it needs OpenSSL 3).
set -e
cd "$(dirname "$0")"
rm -rf work && mkdir work && cd work
mkdir newcerts && : > index.txt && echo 1000 > serial
cat > ca.cnf <<CNF
[ca]
default_ca = CA_default
[CA_default]
dir = .
database = ./index.txt
new_certs_dir = ./newcerts
serial = ./serial
policy = policy_any
unique_subject = no
copy_extensions = copy
default_md = sha256
[policy_any]
commonName = supplied
[v3_ca]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[v3_leaf]
basicConstraints = CA:false
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
CNF
OLD=20190101000000Z; OLD_END=20200101000000Z; LATER=20900101000000Z; FAR=21260101000000Z; NOW=20250101000000Z

# Root CA (the "trusted" one for the tests) and an intermediate CA
openssl req -newkey rsa:2048 -nodes -keyout ca.key -out ca.csr -subj "/CN=EvalCore Test Root CA" 2>/dev/null
openssl ca -batch -config ca.cnf -selfsign -keyfile ca.key -in ca.csr -out ca.pem -startdate $NOW -enddate $FAR -extensions v3_ca -notext 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout int.key -out int.csr -subj "/CN=EvalCore Test Intermediate CA" 2>/dev/null
openssl ca -batch -config ca.cnf -cert ca.pem -keyfile ca.key -in int.csr -out int.pem -startdate $NOW -enddate $FAR -extensions v3_ca -notext 2>/dev/null

# leaf(name, keyspec, san, signer cert, signer key, start, end, md)
leaf() {
  name=$1; keyspec=$2; san=$3; scert=$4; skey=$5; start=$6; end=$7; md=$8
  if [ "$keyspec" = "ec" ]; then openssl ecparam -name prime256v1 -genkey -noout -out $name.key 2>/dev/null; else openssl genrsa -out $name.key $keyspec 2>/dev/null; fi
  openssl req -new -key $name.key -out $name.csr -subj "/CN=site.test" -addext "subjectAltName=$san" 2>/dev/null
  openssl ca -batch -config ca.cnf -cert $scert -keyfile $skey -in $name.csr -out $name.pem -startdate $start -enddate $end -md $md -extensions v3_leaf -notext 2>/dev/null
}
SAN="DNS:site.test,DNS:localhost,IP:127.0.0.1"
leaf good 2048 "$SAN" ca.pem ca.key $NOW $FAR sha256
leaf ec ec "$SAN" ca.pem ca.key $NOW $FAR sha256
leaf weak 1024 "$SAN" ca.pem ca.key $NOW $FAR sha256
leaf sha1 2048 "$SAN" ca.pem ca.key $NOW $FAR sha1
leaf expired 2048 "$SAN" ca.pem ca.key $OLD $OLD_END sha256
leaf notyet 2048 "$SAN" ca.pem ca.key $LATER $FAR sha256
leaf wronghost 2048 "DNS:other.test" ca.pem ca.key $NOW $FAR sha256
leaf viaint 2048 "$SAN" int.pem int.key $NOW $FAR sha256
# self-signed leaf (not made by the CA)
openssl req -newkey rsa:2048 -nodes -keyout selfsigned.key -out selfsigned.csr -subj "/CN=site.test" -addext "subjectAltName=$SAN" 2>/dev/null
openssl ca -batch -config ca.cnf -selfsign -keyfile selfsigned.key -in selfsigned.csr -out selfsigned.pem -startdate $NOW -enddate $FAR -extensions v3_leaf -notext 2>/dev/null

cd ..
for n in good ec weak sha1 expired notyet wronghost viaint selfsigned; do cp work/$n.pem $n.pem; cp work/$n.key $n.key; done
cp work/ca.pem ca.pem; cp work/int.pem int.pem
rm -rf work
echo "done"

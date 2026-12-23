const dns = require('dns');
const net = require('net');
const { UserError } = require('./errors');

// The list of address ranges that a public website must never use.
// These ranges belong to our own computer, private networks, or special uses.
const blockList = new net.BlockList();

const BLOCKED_IPV4 = [
  ['0.0.0.0', 8],        // "this" network
  ['10.0.0.0', 8],       // private network
  ['100.64.0.0', 10],    // shared address space (carrier-grade NAT)
  ['127.0.0.0', 8],      // loopback (localhost)
  ['169.254.0.0', 16],   // link-local, includes the cloud metadata address 169.254.169.254
  ['172.16.0.0', 12],    // private network (172.16.x.x to 172.31.x.x)
  ['192.0.0.0', 24],     // reserved for protocol use
  ['192.0.2.0', 24],     // documentation addresses
  ['192.168.0.0', 16],   // private network
  ['198.18.0.0', 15],    // network testing
  ['198.51.100.0', 24],  // documentation addresses
  ['203.0.113.0', 24],   // documentation addresses
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved
];

const BLOCKED_IPV6 = [
  ['::', 128],           // unspecified address
  ['::1', 128],          // loopback (localhost)
  ['fc00::', 7],         // private network
  ['fe80::', 10],        // link-local
  ['ff00::', 8],         // multicast
  ['2001:db8::', 32],    // documentation addresses
  ['64:ff9b::', 96],     // IPv4 addresses carried inside IPv6
];

BLOCKED_IPV4.forEach(([address, prefix]) => blockList.addSubnet(address, prefix, 'ipv4'));
BLOCKED_IPV6.forEach(([address, prefix]) => blockList.addSubnet(address, prefix, 'ipv6'));

// Returns true if the IP address must not be contacted.
function isBlockedIp(ip) {
  let family;
  if (net.isIPv4(ip)) {
    family = 'ipv4';
  } else if (net.isIPv6(ip)) {
    family = 'ipv6';
  } else {
    return true; // Not a valid IP address, so block it to be safe.
  }

  try {
    return blockList.check(ip, family);
  } catch (err) {
    return true; // If we cannot check it, block it.
  }
}

// Looks up the website name and refuses it if ANY of its addresses is blocked.
async function assertPublicHost(hostname, lookupFn = dns.promises.lookup) {
  // The URL parser keeps the square brackets of IPv6 addresses, for example [::1].
  const host = hostname.replace(/^\[|\]$/g, '');

  let addresses;
  try {
    addresses = await lookupFn(host, { all: true });
  } catch (err) {
    throw new UserError('We could not find this website address.');
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new UserError('We could not find this website address.');
  }

  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new UserError('This address is not allowed.');
    }
  }
}

// A safe version of the DNS lookup used by Node when it opens a connection.
// It checks the address at the moment of connecting, so a website cannot
// show a safe address first and an internal one a second later.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      return callback(err);
    }
    for (const entry of addresses) {
      if (isBlockedIp(entry.address)) {
        return callback(new UserError('This address is not allowed.'));
      }
    }
    if (options && options.all) {
      return callback(null, addresses);
    }
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

module.exports = { isBlockedIp, assertPublicHost, safeLookup };

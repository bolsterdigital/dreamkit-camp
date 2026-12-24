// Inspect container metadata without decoding samples. Walk only the box paths
// used for track descriptions and skip large boxes such as mdat.
function* dozen(bytes: Buffer): Generator<{ type: string; inhoud: Buffer }, void> {
  for (let begin = 0; begin < bytes.length;) {
    if (bytes.length - begin < 8) throw new RangeError();
    const type = bytes.toString('latin1', begin + 4, begin + 8);
    let lengte = bytes.readUInt32BE(begin);
    let kop = 8;
    if (lengte === 1) {
      lengte = Number(bytes.readBigUInt64BE(begin + 8));
      kop = 16;
    } else if (lengte === 0) lengte = bytes.length - begin;
    if (lengte < kop || lengte > bytes.length - begin) throw new RangeError();
    yield { type, inhoud: bytes.subarray(begin + kop, begin + lengte) };
    begin += lengte;
  }
}

function* inhoudVan(bytes: Buffer, type: string): Generator<Buffer, void> {
  for (const doos of dozen(bytes)) if (doos.type === type) yield doos.inhoud;
}

type Descriptor = { tag: number; bytes: Buffer; einde: number };

function descriptor(bytes: Buffer, begin: number): Descriptor {
  const tag = bytes.readUInt8(begin++);
  let lengte = 0;
  for (let i = 0; i < 4; i++) {
    const octet = bytes.readUInt8(begin++);
    lengte = lengte * 128 + (octet & 127);
    if (octet < 128) {
      const einde = begin + lengte;
      if (einde <= bytes.length) return { tag, bytes: bytes.subarray(begin, einde), einde };
      break;
    }
  }
  throw new RangeError();
}

function isAac(inhoud: Buffer): boolean {
  // ISO audio sample entry (version 0), followed by an ES descriptor.
  if (inhoud.readUInt16BE(8) !== 0) return false;
  for (const esds of inhoudVan(inhoud.subarray(28), 'esds')) {
    const es = descriptor(esds, 4);
    if (es.tag !== 3) continue;
    const vlaggen = es.bytes.readUInt8(2);
    let begin = 3;
    if (vlaggen & 0x80) begin += 2;
    if (vlaggen & 0x40) begin += 1 + es.bytes.readUInt8(begin);
    if (vlaggen & 0x20) begin += 2;
    const config = descriptor(es.bytes, begin);
    if (config.tag !== 4) continue;
    const type = config.bytes.readUInt8(0);
    if (type >= 0x66 && type <= 0x68) return true; // MPEG-2 AAC
    if (type !== 0x40) continue;
    for (let offset = 13; offset < config.bytes.length;) {
      const decoder = descriptor(config.bytes, offset);
      if (
        decoder.tag === 5 &&
        [1, 2, 3, 4, 5, 6, 17, 19, 20, 23, 29].includes(decoder.bytes.readUInt8(0) >> 3)
      )
        return true;
      offset = decoder.einde;
    }
  }
  return false;
}

export function isAvcMp4(bytes: Buffer): boolean {
  try {
    const top = dozen(bytes);
    const ftyp = top.next().value;
    if (ftyp?.type !== 'ftyp' || ftyp.inhoud.length < 8 || ftyp.inhoud.length % 4) return false;
    let film: Buffer | undefined;
    let beelddata = false;
    for (const { type, inhoud } of top) {
      if (type === 'moov') {
        if (film) return false;
        film = inhoud;
      }
      if (type === 'mdat' && inhoud.length) beelddata = true;
    }
    if (!film || !beelddata) return false;
    let video = false;
    for (const track of inhoudVan(film, 'trak')) {
      let entries = 0;
      for (const media of inhoudVan(track, 'mdia'))
        for (const info of inhoudVan(media, 'minf'))
          for (const table of inhoudVan(info, 'stbl'))
            for (const stsd of inhoudVan(table, 'stsd')) {
              const start = entries;
              for (const { type, inhoud } of dozen(stsd.subarray(8))) {
                entries++;
                if (type === 'avc1' || type === 'avc3') {
                  if ((inhoudVan(inhoud.subarray(78), 'avcC').next().value?.length ?? 0) < 7)
                    return false;
                  video = true;
                } else if (type !== 'mp4a' || !isAac(inhoud)) return false;
              }
              if (entries - start !== stsd.readUInt32BE(4)) return false;
            }
      if (!entries) return false;
    }
    return video;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

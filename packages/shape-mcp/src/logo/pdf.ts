import { deflateSync } from "node:zlib";
import type { RenderedImage } from "@resvg/resvg-js";

/** A PDF with one picture per page: enough to mail a presentation or show it full screen. */
export function writePdf(pages: readonly RenderedImage[], width: number, height: number): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const offsets: number[] = [];
  let length = chunks[0]!.length;
  const add = (id: number, body: string, stream?: Buffer) => {
    offsets[id] = length;
    const head = Buffer.from(
      `${id} 0 obj\n${stream ? body.replace(">>", ` /Length ${stream.length} >>`) : body}\n${stream ? "stream\n" : ""}`,
    );
    const tail = Buffer.from(`${stream ? "\nendstream\n" : ""}endobj\n`);
    for (const chunk of [head, ...(stream ? [stream] : []), tail]) {
      chunks.push(chunk);
      length += chunk.length;
    }
  };
  const page = (i: number) => 3 + i * 3;
  add(1, "<< /Type /Catalog /Pages 2 0 R >>");
  add(
    2,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${page(i)} 0 R`).join(" ")}] >>`,
  );
  const w = width / 2;
  const h = height / 2;
  pages.forEach((image, i) => {
    const id = page(i);
    add(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${id + 1} 0 R /Resources << /XObject << /P ${id + 2} 0 R >> >> >>`,
    );
    add(id + 1, "<< >>", Buffer.from(`${w} 0 0 ${h} 0 0 cm /P Do`));
    add(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode >>`,
      deflateSync(withoutAlpha(image.pixels)),
    );
  });
  const count = offsets.length;
  const table = offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  chunks.push(
    Buffer.from(
      `xref\n0 ${count}\n0000000000 65535 f \n${table}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(chunks);
}

function withoutAlpha(rgba: Buffer) {
  const pixels = Buffer.alloc((rgba.length / 4) * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4) {
    pixels[o++] = rgba[i]!;
    pixels[o++] = rgba[i + 1]!;
    pixels[o++] = rgba[i + 2]!;
  }
  return pixels;
}

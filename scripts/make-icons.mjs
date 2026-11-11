// 生成网页图标：深绿圆角方块上一个白色圆环和中间一个点，意思是“记住的一件事”。
// 不依赖绘图软件，直接算出每个像素再写成 PNG。改图标后运行：node scripts/make-icons.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../src/channels/web/icons");
const BACKGROUND = [0x2f, 0x6b, 0x5e];
const FOREGROUND = [0xff, 0xff, 0xff];
// 每个像素取 4×4 个采样点求平均，边缘才不会有锯齿。
const SAMPLES = 4;

/** 某一点（0 到 1 的坐标）是什么颜色、多不透明。maskable 图标铺满整块，系统会自己裁成圆形或圆角。 */
function shade(x, y, maskable) {
	const corner = maskable ? 0 : 0.22;
	if (!insideRoundedSquare(x, y, corner)) return null;
	// maskable 图标的安全区只有中间 80%，图案要缩小一点。
	const scale = maskable ? 0.8 : 1;
	const dx = (x - 0.5) / scale;
	const dy = (y - 0.5) / scale;
	const distance = Math.hypot(dx, dy);
	const ring = distance > 0.24 && distance < 0.33;
	const dot = distance < 0.09;
	return ring || dot ? FOREGROUND : BACKGROUND;
}

function insideRoundedSquare(x, y, radius) {
	if (radius === 0) return true;
	const cx = Math.min(Math.max(x, radius), 1 - radius);
	const cy = Math.min(Math.max(y, radius), 1 - radius);
	return Math.hypot(x - cx, y - cy) <= radius;
}

function render(size, maskable) {
	const pixels = Buffer.alloc(size * size * 4);
	for (let py = 0; py < size; py++) {
		for (let px = 0; px < size; px++) {
			let r = 0;
			let g = 0;
			let b = 0;
			let a = 0;
			for (let sy = 0; sy < SAMPLES; sy++) {
				for (let sx = 0; sx < SAMPLES; sx++) {
					const color = shade((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size, maskable);
					if (!color) continue;
					r += color[0];
					g += color[1];
					b += color[2];
					a += 1;
				}
			}
			const offset = (py * size + px) * 4;
			pixels[offset] = a ? r / a : 0;
			pixels[offset + 1] = a ? g / a : 0;
			pixels[offset + 2] = a ? b / a : 0;
			pixels[offset + 3] = Math.round((a / (SAMPLES * SAMPLES)) * 255);
		}
	}
	return encodePng(size, pixels);
}

function encodePng(size, pixels) {
	// 每一行前面加一个字节的过滤方式（0 = 不过滤）。
	const raw = Buffer.alloc(size * (size * 4 + 1));
	for (let y = 0; y < size; y++) pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size, 0);
	header.writeUInt32BE(size, 4);
	header[8] = 8; // 每个通道 8 位
	header[9] = 6; // RGBA
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(raw, { level: 9 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function chunk(type, data) {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, crc]);
}

function crc32(buffer) {
	let crc = 0xffffffff;
	for (const byte of buffer) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}

mkdirSync(OUT, { recursive: true });
for (const [name, size, maskable] of [
	["icon-32.png", 32, false],
	["icon-180.png", 180, false],
	["icon-192.png", 192, false],
	["icon-512.png", 512, false],
	["icon-maskable-512.png", 512, true],
]) {
	writeFileSync(join(OUT, name), render(size, maskable));
	console.log(`已生成 ${name}`);
}

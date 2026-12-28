// ブラシの印(線分とスタンプ)を描く。拡張の shade() はこの後ろにつながる。
// 形は距離関数で求めるので、縁がにじまず、線分の継ぎ目も出ない。

struct Mark {
  pos: vec2f,      // 紙の上の位置(px)
  uv: vec2f,       // スタンプ: 中心が 0、縁が ±1(向きと扁平率に沿う)。線: x が中心からのずれ(±1)、y は 0
  distance: f32,   // 縁までの距離(px)。内側が負
  coverage: f32,   // 縁をなめらかにした形(0〜1)
  color: vec3f,
  opacity: f32,
  along: f32,      // 描き始めからの道のり(px)
  radius: f32,     // その場所での半径(px)
  random: f32,     // 印ごとの乱数(0〜1)
  data: vec4f,     // TypeScript から渡した値
}

@group(0) @binding(0) var<uniform> mark_paper: vec4f; // xy = 紙の大きさ

struct MarkInstance {
  @location(0) a: vec4f, // xy = 位置, z = 半径, w = 道のり
  @location(1) b: vec4f,
  @location(2) color: vec4f, // rgb, 乱数
  @location(3) shape: vec4f, // cos, sin, 扁平率, 種類(0 = 線, 1 = スタンプ)
  @location(4) data: vec4f,
  @location(5) opacity: vec2f,
}

struct MarkVaryings {
  @builtin(position) clip: vec4f,
  @location(0) pos: vec2f,
  @location(1) @interpolate(flat) a: vec4f,
  @location(2) @interpolate(flat) b: vec4f,
  @location(3) @interpolate(flat) color: vec4f,
  @location(4) @interpolate(flat) shape: vec4f,
  @location(5) @interpolate(flat) data: vec4f,
  @location(6) @interpolate(flat) opacity: vec2f,
}

@vertex
fn mark_vs(@builtin(vertex_index) i: u32, in: MarkInstance) -> MarkVaryings {
  let d = in.b.xy - in.a.xy;
  let len = length(d);
  var dir = in.shape.xy;
  if (in.shape.w < 0.5 && len > 1e-6) { dir = d / len; }
  let normal = vec2f(-dir.y, dir.x);
  let pad = max(max(in.a.z, in.b.z), 0.5) + 1.0;
  let corner = vec2f(f32(i & 1u), f32(i >> 1u));
  let pos = in.a.xy
    + dir * mix(-pad, len + pad, corner.x)
    + normal * mix(-pad, pad, corner.y);

  var out: MarkVaryings;
  out.clip = vec4f(pos / mark_paper.xy * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  out.pos = pos;
  out.a = in.a;
  out.b = in.b;
  out.color = in.color;
  out.shape = in.shape;
  out.data = in.data;
  out.opacity = in.opacity;
  return out;
}

fn mark_capsule(point: vec2f, a: vec2f, b: vec2f, ra: f32, rb: f32) -> f32 {
  let p = point - a;
  let d = b - a;
  let h = dot(d, d);
  let slope = ra - rb;
  if (h <= slope * slope + 1e-6) {
    // 一方の円がもう一方を含む
    return min(length(p) - ra, length(point - b) - rb);
  }
  let q = vec2f(abs(dot(p, vec2f(d.y, -d.x))), dot(p, d)) / h;
  let c = vec2f(sqrt(h - slope * slope), slope);
  let k = c.x * q.y - c.y * q.x;
  if (k < 0.0) { return length(p) - ra; }
  if (k > c.x) { return length(point - b) - rb; }
  return dot(c, q) - ra;
}

@fragment
fn mark_fs(in: MarkVaryings) -> @location(0) vec4f {
  var m: Mark;
  m.pos = in.pos;
  m.color = in.color.rgb;
  m.random = in.color.w;
  m.data = in.data;

  // 1px より細い形は、幅を 1px のまま薄くして途切れを防ぐ
  var thin = 1.0;
  if (in.shape.w < 0.5) {
    let d = in.b.xy - in.a.xy;
    let len2 = dot(d, d);
    let t = clamp(dot(in.pos - in.a.xy, d) / max(len2, 1e-6), 0.0, 1.0);
    m.radius = mix(in.a.z, in.b.z, t);
    m.along = mix(in.a.w, in.b.w, t);
    m.opacity = mix(in.opacity.x, in.opacity.y, t);
    m.distance = mark_capsule(in.pos, in.a.xy, in.b.xy, max(in.a.z, 0.5), max(in.b.z, 0.5));
    let dir = select(vec2f(1.0, 0.0), d / sqrt(max(len2, 1e-12)), len2 > 1e-12);
    let side = dot(in.pos - in.a.xy, vec2f(-dir.y, dir.x));
    m.uv = vec2f(side / max(m.radius, 0.5), 0.0);
    thin = clamp(2.0 * m.radius, 0.0, 1.0);
  } else {
    let p = in.pos - in.a.xy;
    let axis = in.shape.xy;
    let radii = vec2f(in.a.z, in.a.z * in.shape.z);
    let safe = max(radii, vec2f(0.5));
    m.uv = vec2f(dot(p, axis), dot(p, vec2f(-axis.y, axis.x))) / safe;
    m.radius = in.a.z;
    m.along = in.a.w;
    m.opacity = in.opacity.x;
    let f = length(m.uv);
    let slope = length(m.uv / safe) / max(f, 1e-6);
    m.distance = select(-safe.y, (f - 1.0) / max(slope, 1e-6), f > 1e-4);
    thin = clamp(2.0 * radii.x, 0.0, 1.0) * clamp(2.0 * radii.y, 0.0, 1.0);
  }
  m.coverage = clamp(0.5 - m.distance, 0.0, 1.0) * thin;

  let c = clamp(shade(m), vec4f(0.0), vec4f(1.0));
  return vec4f(c.rgb * c.a, c.a);
}

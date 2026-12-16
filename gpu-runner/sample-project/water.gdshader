// Harbor water surface. RAYMARCH_STEPS and the normal reconstruction are the
// knobs a "regression" branch typically touches (more steps = slower frames,
// broken normals = visible render diff).
// Refactor only: no change to the rendered image or frame cost (FrameGate PASS demo).
shader_type spatial;
render_mode cull_disabled;

uniform vec4 deep_color : source_color = vec4(0.02, 0.10, 0.18, 1.0);
uniform vec4 shallow_color : source_color = vec4(0.10, 0.38, 0.45, 1.0);
uniform float wave_height = 0.35;
uniform int RAYMARCH_STEPS = 24;

float wave(vec2 p, float t) {
	float h = 0.0;
	float amp = 1.0;
	vec2 dir = vec2(1.0, 0.3);
	for (int i = 0; i < 5; i++) {
		h += amp * sin(dot(p, dir) * (0.6 + float(i) * 0.45) + t * (1.0 + float(i) * 0.3));
		dir = mat2(vec2(0.8, -0.6), vec2(0.6, 0.8)) * dir;
		amp *= 0.55;
	}
	return h;
}

void vertex() {
	VERTEX.y += wave(VERTEX.xz, TIME) * wave_height;
}

void fragment() {
	vec2 p = (INV_VIEW_MATRIX * vec4(VERTEX, 1.0)).xz;
	float e = 0.05;
	float hx = wave(p + vec2(e, 0.0), TIME) - wave(p - vec2(e, 0.0), TIME);
	float hz = wave(p + vec2(0.0, e), TIME) - wave(p - vec2(0.0, e), TIME);
	vec3 n_world = normalize(vec3(-hx * wave_height, 2.0 * e, -hz * wave_height));
	NORMAL = normalize((VIEW_MATRIX * vec4(n_world, 0.0)).xyz);

	// Cheap screen-space "foam" march: cost scales linearly with RAYMARCH_STEPS.
	float foam = 0.0;
	vec2 q = p * 0.35;
	for (int i = 0; i < RAYMARCH_STEPS; i++) {
		q += vec2(0.013, 0.007) * float(i);
		foam += smoothstep(1.55, 1.75, wave(q, TIME * 0.7)) / float(RAYMARCH_STEPS);
	}
	float fresnel = pow(1.0 - clamp(dot(NORMAL, VIEW), 0.0, 1.0), 4.0);
	ALBEDO = mix(deep_color.rgb, shallow_color.rgb, fresnel) + vec3(foam * 0.6);
	ROUGHNESS = 0.08;
	METALLIC = 0.0;
	SPECULAR = 0.6;
}

// Kopiert transformers.js + ONNX-Runtime (WebGPU/WASM) nach src/vendor, damit nichts von einem CDN geladen wird.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = path.join(root, 'src', 'vendor', 'transformers');
fs.mkdirSync(out, { recursive: true });
const tf = path.join(root, 'node_modules', '@huggingface', 'transformers', 'dist');
const ort = path.join(root, 'node_modules', 'onnxruntime-web', 'dist');
// .mjs wird als .js abgelegt: manche einfachen Server liefern .mjs mit falschem MIME-Typ aus
for (const [dir, f, to] of [[tf, 'transformers.min.js'], [ort, 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.js'], [ort, 'ort-wasm-simd-threaded.asyncify.wasm']]) {
  fs.copyFileSync(path.join(dir, f), path.join(out, to || f));
  console.log('kopiert', to || f);
}

// three.js ebenfalls nach src/vendor: electron-builder lässt Ordner namens „examples“ aus node_modules weg,
// dadurch fehlten in der fertigen exe OrbitControls, Exporter und Loader.
const three = path.join(root, 'node_modules', 'three');
const tout = path.join(root, 'src', 'vendor', 'three');
fs.rmSync(tout, { recursive: true, force: true });
fs.mkdirSync(tout, { recursive: true });
fs.copyFileSync(path.join(three, 'build', 'three.module.js'), path.join(tout, 'three.module.js'));
fs.cpSync(path.join(three, 'examples', 'jsm'), path.join(tout, 'addons'), { recursive: true });
fs.copyFileSync(path.join(three, 'LICENSE'), path.join(tout, 'LICENSE'));
console.log('kopiert three.js', require(path.join(three, 'package.json')).version);

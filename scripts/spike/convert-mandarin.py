#!/usr/bin/env python3
"""Turns the Mandarin lyrics model's PyTorch weights into the ONNX file the
studio runs, the way the English one ships: 4-bit weights for the big matrix
multiplications and 16-bit floats for the rest, 16 kHz mono in, 20 ms frames
out. Run by `node scripts/spike/models.mjs lyrics`, never by hand and never
in the build.

    convert-mandarin.py <folder with config.json, vocab.json, pytorch_model.bin> <output folder>

Writes <output>/model.onnx and <output>/tokens.json, the model's characters in
the order of its output classes.
"""
import json
import sys
from pathlib import Path

import onnx
import torch
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
from onnxruntime.transformers.float16 import convert_float_to_float16
from transformers import Wav2Vec2Config, Wav2Vec2ForCTC

source, target = Path(sys.argv[1]), Path(sys.argv[2])
target.mkdir(parents=True, exist_ok=True)

vocabulary = json.loads((source / 'vocab.json').read_text(encoding='utf-8'))
tokens = [''] * len(vocabulary)
for token, index in vocabulary.items():
    tokens[index] = token

config = Wav2Vec2Config.from_pretrained(source)
config.vocab_size = len(tokens)
config.architectures = None
model = Wav2Vec2ForCTC(config)
# The recipe that trained it puts a layer norm between the encoder and the classifier.
model.lm_head = torch.nn.Sequential(torch.nn.LayerNorm(config.hidden_size), model.lm_head)
loaded = model.load_state_dict(torch.load(source / 'pytorch_model.bin', map_location='cpu'), strict=False)
if loaded.missing_keys or loaded.unexpected_keys:
    raise SystemExit(f'weights do not fit the model: {loaded}')
model.eval()


class Logits(torch.nn.Module):
    def __init__(self, inner):
        super().__init__()
        self.inner = inner

    def forward(self, input_values):
        return self.inner(input_values).logits


whole = target / 'whole.onnx'
torch.onnx.export(
    Logits(model),
    (torch.randn(1, 48000) * 0.1,),
    str(whole),
    input_names=['input_values'],
    output_names=['logits'],
    dynamic_axes={'input_values': {0: 'batch', 1: 'samples'}, 'logits': {0: 'batch', 1: 'frames'}},
    opset_version=17,
    dynamo=False,
)
quantizer = MatMulNBitsQuantizer(onnx.load(str(whole)), bits=4, block_size=64, is_symmetric=True, accuracy_level=4)
quantizer.process()
small = convert_float_to_float16(quantizer.model.model, keep_io_types=True)
onnx.save(small, str(target / 'model.onnx'))
whole.unlink()
(target / 'tokens.json').write_text(json.dumps(tokens, ensure_ascii=False), encoding='utf-8')

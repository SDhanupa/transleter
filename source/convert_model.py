"""Prepares the model files for Transletert/model/onnx. Usage: convert_model.py SOURCE_DIR OUTPUT_DIR

1. The decoder's last step unpacked the whole 256,206-word table to 1 GB of floats. It now multiplies
   the compact 8-bit table directly (DynamicQuantizeLinear + MatMulInteger).
2. Weights go to separate *_data files, so the browser loads them once instead of copying them.
3. Files over 48 MB are split into .partNN files, because GitHub refuses files over 100 MB.
"""
import os, sys, numpy as np, onnx
from onnx import AttributeProto as A, helper as h, numpy_helper as nh, TensorProto as T
from onnx.external_data_helper import set_external_data
SRC, OUT = sys.argv[1], sys.argv[2]
W = 'model.shared.weight_merged_0'

def fix_branch(g):
    nodes, tail = [], []
    for n in g.node:
        if n.op_type == 'Transpose' and W + '_quantized' in n.input: continue
        if n.op_type == 'DequantizeLinear' and n.output[0] == 'model.shared.weight_transposed': continue
        if n.op_type == 'Gather' and n.input[0] == W + '_quantized':
            # The table is stored turned on its side: pick columns, then turn the result back.
            nodes += [h.make_node('Gather', [W + '_turned', n.input[1]], ['tl_picked'], axis=1),
                      h.make_node('Transpose', ['tl_picked'], [n.output[0]], perm=[1, 2, 0])]
            continue
        if n.op_type == 'MatMul' and 'model.shared.weight_transposed' in n.input:
            nodes += [h.make_node('DynamicQuantizeLinear', [n.input[0]], ['tl_q', 'tl_scale', 'tl_zero']),
                      h.make_node('MatMulInteger', ['tl_q', W + '_turned', 'tl_zero', W + '_zero_point'], ['tl_int']),
                      h.make_node('Cast', ['tl_int'], ['tl_float'], to=T.FLOAT),
                      h.make_node('Mul', ['tl_scale', W + '_scale'], ['tl_both']),
                      h.make_node('Mul', ['tl_float', 'tl_both'], [n.output[0]])]
            continue
        nodes.append(n)
    del g.node[:]; g.node.extend(nodes)

def save(m, name):
    at = 0
    with open(f'{OUT}/{name}.onnx_data', 'wb') as f:
        def walk(g):
            nonlocal at
            for t in g.initializer:
                if len(t.raw_data) >= 1024:
                    pad = -at % 4096; f.write(b'\0' * pad); at += pad
                    size = len(t.raw_data); f.write(t.raw_data)
                    set_external_data(t, location=f'{name}.onnx_data', offset=at, length=size)
                    t.ClearField('raw_data'); at += size
            for n in g.node:
                for a in n.attribute:
                    if a.type == A.GRAPH: walk(a.g)
        walk(m.graph)
    open(f'{OUT}/{name}.onnx', 'wb').write(m.SerializeToString())
    print(name, 'weights', at)
    with open(f'{OUT}/{name}.onnx_data', 'rb') as f:
        for i, part in enumerate(iter(lambda: f.read(48_000_000), b'')):
            open(f'{OUT}/{name}.onnx_data.part{i:02d}', 'wb').write(part)
    os.remove(f'{OUT}/{name}.onnx_data')

save(onnx.load(f'{SRC}/encoder_model_quantized.onnx'), 'encoder_model_quantized')
m = onnx.load(f'{SRC}/decoder_model_merged_quantized.onnx')
for t in m.graph.initializer:
    if t.name == W + '_quantized':
        t.CopyFrom(nh.from_array(np.ascontiguousarray(nh.to_array(t).T), W + '_turned'))
for n in m.graph.node:
    if n.op_type == 'If':
        for a in n.attribute: fix_branch(a.g)
save(m, 'decoder_model_merged_quantized')

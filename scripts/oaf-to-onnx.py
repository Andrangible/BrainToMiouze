"""Builds an ONNX graph of Magenta's Onsets & Frames (onsets_frames_uni, the TF.js checkpoint).

Inputs:
- `mel`: [1, frames, 229], log mel spectrogram as magenta computes it (16 kHz, hop 512);
- `range`: int64 [2], the frames [begin, end) of `mel` whose outputs are wanted: the frames around them only
  give the convolutions their context (3 frames each side are enough);
- `onsets_h`, `onsets_c`, `frame_h`, `frame_c`: [1, 1, 384], the states of the two LSTMs (zeros at the start).
Outputs: `onsets_out`, `frames_out` (probabilities), `velocities` (0..1, magenta maps them to 10..90), each
[end - begin, 88], and the LSTM states after the last frame (`*_h_out`, `*_c_out`), for the next chunk.
Same network as magenta's model.js. Run in chunks with the states carried over, it gives the same outputs as
on the whole sequence, with a bounded memory (about 260 MB for 90 s at once). Checked against
@magenta/music 1.23.1 on the 13 Dec. take: same notes.

  pip install onnx numpy
  # checkpoint: weights_manifest.json and its 15 shards, from
  # https://storage.googleapis.com/magentadata/js/checkpoints/transcription/onsets_frames_uni/
  python3 scripts/oaf-to-onnx.py <checkpoint dir> <out.onnx> [fp16]
"""
import json, sys
import numpy as np
import onnx
from onnx import helper as h, TensorProto as T, numpy_helper as nh

ckpt, out = sys.argv[1], sys.argv[2]
half = len(sys.argv) > 3 and sys.argv[3] == 'fp16'
manifest = json.load(open(f'{ckpt}/weights_manifest.json'))
blob = b''.join(open(f'{ckpt}/{p}', 'rb').read() for g in manifest for p in g['paths'])
W, pos = {}, 0
for g in manifest:
    for w in g['weights']:
        n = int(np.prod(w['shape']))
        W[w['name']] = np.frombuffer(blob, np.float32, n, pos).reshape(w['shape'])
        pos += 4 * n

nodes, inits = [], []
def const(name, arr):
    arr = np.asarray(arr)
    if half and arr.dtype == np.float32 and arr.size > 1000:
        # Big weights stored in float16, cast back to float32 inside the graph.
        inits.append(nh.from_array(arr.astype(np.float16), name + '_h'))
        nodes.append(h.make_node('Cast', [name + '_h'], [name], to=T.FLOAT))
    else:
        inits.append(nh.from_array(arr, name))
    return name
def node(op, ins, out, **kw):
    nodes.append(h.make_node(op, ins, [out], **kw)); return out

EPS = 1e-3  # Keras BatchNormalization default
def conv_bn_relu(x, scope, i):
    w = W[f'{scope}/conv{i}/weights']                       # HWIO
    s = 1 / np.sqrt(W[f'{scope}/conv{i}/BatchNorm/moving_variance'] + EPS)
    wk = (w * s).transpose(3, 2, 0, 1).astype(np.float32)     # OIHW, batch norm folded in
    b = (W[f'{scope}/conv{i}/BatchNorm/beta'] - W[f'{scope}/conv{i}/BatchNorm/moving_mean'] * s).astype(np.float32)
    y = node('Conv', [x, const(f'{scope}_c{i}_w', wk), const(f'{scope}_c{i}_b', b)], f'{scope}_c{i}', pads=[1, 1, 1, 1])
    return node('Relu', [y], f'{scope}_r{i}')

def dense(x, name, wname, act):
    y = node('MatMul', [x, const(name + '_w', W[wname + '/weights'])], name + '_mm')
    y = node('Add', [y, const(name + '_b', W[wname + '/biases'])], name + '_add')
    return node(act, [y], name) if act else y

def cnn(scope, final=None, act=None):
    x = conv_bn_relu('mel4', scope, 0)
    x = conv_bn_relu(x, scope, 1)
    x = node('MaxPool', [x], f'{scope}_p1', kernel_shape=[1, 2], strides=[1, 2])
    x = conv_bn_relu(x, scope, 2)
    x = node('MaxPool', [x], f'{scope}_p2', kernel_shape=[1, 2], strides=[1, 2])   # [1, 96, T, 57]
    x = node('Transpose', [x], f'{scope}_t', perm=[0, 2, 3, 1])                     # [1, T, 57, 96]
    x = node('Reshape', [x, const(f'{scope}_shape', np.array([1, -1, 57 * 96], np.int64))], f'{scope}_flat')
    x = node('Slice', [x, 'begin', 'end', 'ax1'], f'{scope}_range')                  # the wanted frames
    x = dense(x, f'{scope}_fc', f'{scope}/fc_end', 'Relu')
    return dense(x, f'{scope}_out', f'{scope}/{final}', act) if final else x

def lstm(x, scope, dense_name):
    """Unidirectional LSTM of 384 units (cudnn-compatible TF weights, gates i c f o) + sigmoid dense."""
    p = f'{scope}/cudnn_lstm/rnn/multi_rnn_cell/cell_0/cudnn_compatible_lstm_cell'
    k, b, H = W[p + '/kernel'], W[p + '/bias'].copy(), 384
    gi, gc, gf, go = np.split(k, 4, axis=1)
    bi, bc, bf, bo = np.split(b, 4)
    kk = np.concatenate([gi, go, gf, gc], axis=1)            # ONNX order: i o f c
    bb = np.concatenate([bi, bo, bf + 1.0, bc])              # forget bias 1.0, as magenta
    n_in = k.shape[0] - H
    w_ = kk[:n_in].T[None].astype(np.float32)
    r_ = kk[n_in:].T[None].astype(np.float32)
    B = np.concatenate([bb, np.zeros(4 * H)])[None].astype(np.float32)
    xs = node('Transpose', [x], f'{scope}_seq', perm=[1, 0, 2])                       # [T, 1, in]
    nodes.append(h.make_node('LSTM', [xs, const(f'{scope}_W', w_), const(f'{scope}_R', r_), const(f'{scope}_B', B),
                                      '', f'{scope}_h', f'{scope}_c'],
                             [f'{scope}_y', f'{scope}_h_out', f'{scope}_c_out'], hidden_size=H))   # [T, 1, 1, H]
    y = f'{scope}_y'
    y = node('Squeeze', [y, const(f'{scope}_ax', np.array([1, 2], np.int64))], f'{scope}_hs')  # [T, H]
    return dense(y, f'{scope}_probs', f'{scope}/{dense_name}', 'Sigmoid')

nodes.append(h.make_node('Unsqueeze', ['mel', const('ax1', np.array([1], np.int64))], ['mel4']))
node('Slice', ['range', const('i0', np.array([0], np.int64)), const('i1', np.array([1], np.int64))], 'begin')
node('Slice', ['range', 'i1', const('i2', np.array([2], np.int64))], 'end')
onsets = lstm(cnn('onsets'), 'onsets', 'onset_probs')
activation = node('Squeeze', [cnn('frame', 'activation_probs', 'Sigmoid'), const('ax0', np.array([0], np.int64))], 'activation')
frame_in = node('Concat', [onsets, activation], 'frame_in', axis=-1)
frame_in = node('Unsqueeze', [frame_in, 'ax0'], 'frame_in3')
frames = lstm(frame_in, 'frame', 'frame_probs')
vel = node('Squeeze', [cnn('velocity', 'onset_velocities', None), 'ax0'], 'vel_raw')
vel = node('Clip', [vel, const('zero', np.array(0, np.float32)), const('one', np.array(1, np.float32))], 'velocities')
nodes.append(h.make_node('Identity', [onsets], ['onsets_out']))
nodes.append(h.make_node('Identity', [frames], ['frames_out']))
STATES = ['onsets_h', 'onsets_c', 'frame_h', 'frame_c']
graph = h.make_graph(nodes, 'onsets_frames_uni',
    [h.make_tensor_value_info('mel', T.FLOAT, [1, 'T', 229]), h.make_tensor_value_info('range', T.INT64, [2])]
    + [h.make_tensor_value_info(n, T.FLOAT, [1, 1, 384]) for n in STATES],
    [h.make_tensor_value_info(n, T.FLOAT, ['N', 88]) for n in ['onsets_out', 'frames_out', 'velocities']]
    + [h.make_tensor_value_info(n + '_out', T.FLOAT, [1, 1, 384]) for n in STATES], inits)
model = h.make_model(graph, opset_imports=[h.make_opsetid('', 17)])
model.ir_version = 8
onnx.checker.check_model(model)
onnx.save(model, out)
print('saved', out)

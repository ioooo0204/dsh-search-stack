"""Local inference. Model inputs are plain JSON/token IDs, never Python objects from disk."""
import os
os.environ.update(OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", TOKENIZERS_PARALLELISM="false")
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


class Encoder:
    def __init__(self, root, cross=False, threads=3, english=False):
        self.cross = cross
        self.english = english
        stem = "cross-" if cross or english else ""
        self.tok = Tokenizer.from_file(str(Path(root) / (stem+"tokenizer.json")))
        self.tok.enable_padding(pad_id=0 if cross or english else 1)
        if english:
            stem = "english-"
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.net = ort.InferenceSession(str(Path(root)/(stem+"model_quantized.onnx")),
                                       sess_options=opts, providers=["CPUExecutionProvider"])
        self.names = {n.name for n in self.net.get_inputs()}

    def encode(self, texts, query=False, limit=128, batch=16):
        self.tok.enable_truncation(max_length=limit)
        texts = list(texts)
        if not texts:
            return np.empty((0, 384), np.float32)
        result = np.empty(len(texts) if self.cross else (len(texts),384), np.float32)
        order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
        for start in range(0, len(order), batch):
            ids = order[start:start+batch]
            prefix = "query: " if query else "passage: "
            if self.english:
                prefix = "Represent this sentence for searching relevant passages: " if query else ""
            enc = self.tok.encode_batch([texts[i] if self.cross else prefix+texts[i] for i in ids])
            args = {k: np.asarray([getattr(x, attr) for x in enc],np.int64)
                    for k, attr in (("input_ids","ids"),("attention_mask","attention_mask"),("token_type_ids","type_ids"))
                    if k in self.names}
            out = self.net.run(None,args)[0]
            if self.cross:
                result[ids] = out.reshape(-1)
            else:
                vec = out[:,0] if self.english else (out * args["attention_mask"][:,:,None].astype(np.float32)).sum(axis=1)
                result[ids] = vec / np.maximum(np.linalg.norm(vec, axis=1, keepdims=True), 1e-9)
        return result


def record(row):
    return " ".join((row["topic"],row["title"],row["terms"][:280]))


def build(catalog, models, output):
    data = Path(catalog).read_bytes()
    items = json.loads(data)["items"]
    lines = [record(r) for r in items]
    keys = [hashlib.sha256(s.encode()).hexdigest() for s in lines]
    old = {}
    if Path(output).exists():
        with np.load(output,allow_pickle=False) as z:
            old = dict(zip(z['keys'], z['vectors']))
    new = {k:t for k,t in zip(keys,lines) if k not in old}
    if new:
        encoder = Encoder(models,threads=5)
        pending = list(new)
        for start in range(0,len(pending),1024):
            group = pending[start:start+1024]
            old.update(zip(group,encoder.encode([new[k] for k in group],limit=72,batch=24)))
            print(start+len(group),"/",len(pending),flush=True)
    with open(str(output)+".partial","wb") as f:
        np.savez(f, keys=np.array(keys),vectors=np.asarray([old[k] for k in keys],np.float16),
                 catalog=hashlib.sha256(data).hexdigest())
    os.replace(str(output)+".partial",output)


if __name__ == "__main__":
    build(*sys.argv[1:])

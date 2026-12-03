"""Exercise the packaged native messaging host and recorder with local PCM fixtures."""
import argparse
import base64
import json
import math
import os
import resource
import struct
import subprocess
import tempfile
import threading
import time
import uuid
import wave
from array import array
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("helper", type=Path)
parser.add_argument("--long", action="store_true")
parser.add_argument("--faults", action="store_true")
parser.add_argument("--test-volume", type=Path, help="dedicated mounted disk image of at most 128 MiB")
args = parser.parse_args()
helper = str(args.helper.resolve())

def envelope(value):
    data = json.dumps(value).encode()
    return struct.pack("<I", len(data)) + data

def pcm(freq):
    samples = array("h", (int(9000 * math.sin(i*2*math.pi*freq/48000)) for i in range(4096)))
    return envelope({"pcm": base64.b64encode(samples.tobytes()).decode()})

class Session:
    def __init__(self, root, frequency, **policy):
        self.title = "Mewno test " + str(uuid.uuid4())
        self.folder = root / self.title
        self.folder.mkdir()
        self.plan = dict(title=self.title, channel="all", warn=False, saved=False, errors=False, transcribed=False, **policy)
        (self.folder / "session.json").write_text(json.dumps(self.plan))
        self.host = subprocess.Popen([helper,"chrome-extension://bbjnlnpdccakndaogcmfgkjfjgdnmlbn/"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.host.stdin.write(envelope({"title":self.title})); self.host.stdin.flush()
        self.id = None
        for _ in range(100):
            available = json.loads(subprocess.check_output([helper,"list","tab"]))["apps"]
            self.id = next((t["id"] for t in available if t["name"]==self.title),None)
            if self.id: break
            time.sleep(.05)
        assert self.id
        self.proc = subprocess.Popen([helper,"tab","",str(self.folder),"final",self.id],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
        self.events=[]
        threading.Thread(target=lambda:self.events.extend(json.loads(l) for l in self.proc.stdout),daemon=True).start()
        self.frame=pcm(frequency)
        self.stop = False
        self.sent = 0
    def feed(self,limit=0,fast=False):
        while not self.stop and (not limit or self.sent<limit):
            try:
                self.host.stdin.write(self.frame); self.host.stdin.flush()
                size=struct.unpack("<I",self.host.stdout.read(4))[0]
                if json.loads(self.host.stdout.read(size)).get("stop"): break
            except (BrokenPipeError,struct.error): break
            self.sent+=1
            if not fast: time.sleep(4096/48000)
    def run(self,*args):
        self.sender=threading.Thread(target=self.feed,args=args,daemon=True);self.sender.start()
    def command(self,msg):
        self.proc.stdin.write((msg+"\n").encode());self.proc.stdin.flush()
    def finish(self):
        self.proc.wait(timeout=12);self.stop=True
        self.host.stdin.close(); self.host.wait(timeout=4)
        assert self.proc.returncode==0,self.events[-4:]
        with wave.open(str(self.folder/"mix.wav")) as w:
            n=w.getnframes()
            buf=array("h",w.readframes(min(n,32000)))
            crossings=sum(a<0<=b for a,b in zip(buf,buf[1:]))
        return n/16000,crossings/(len(buf)/16000),json.loads((self.folder/"session.json").read_text())

with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    a=Session(root,375,duration=2.5)
    b=Session(root,750,silence=3.0)
    a.run();b.run()
    time.sleep(1)
    a.plan.update(duration=4,title="변경한 강의")
    a.command(json.dumps(a.plan))
    a.command("pause");time.sleep(.5);a.command("resume")
    length,freq,opts=a.finish()
    assert 2.5<length<4 and abs(freq-375)<6 and opts["reason"]=="타이머 종료" and opts["title"]=="변경한 강의",(length,freq,opts)
    assert b.proc.poll() is None
    b.frame=pcm(0)
    time.sleep(1.2);b.command("continue")
    time.sleep(2.2);assert b.proc.poll() is None
    _,freq,opts=b.finish()
    assert abs(freq-750)<6 and opts["reason"]=="무음 종료"
    assert any(e.get("quiet",0)>1 for e in b.events)
    print("real native hosts: independent 375/750 Hz streams, rename, timer extension while running, pause/resume, silence and continue passed",flush=True)
    timed = Session(root, 375, deadline=time.time() + 3.5)
    timed.run()
    time.sleep(1.1)
    timed.command("pause")
    length, _, opts = timed.finish()
    assert 0 < length < 2.2 and opts["reason"] == "예약 시각 종료", (length, opts)
    print("absolute deadline while paused passed", flush=True)
    if args.long:
        silent = Session(root, 0, silence=32.0)
        silent.run()
        time.sleep(2.5)
        assert not any(e.get("quiet", 0) > 0 for e in silent.events)
        silent.frame = pcm(375)
        time.sleep(1)
        silent.frame = pcm(0)
        silent.proc.wait(timeout=36)
        _, _, opts = silent.finish()
        first = next(e for e in silent.events if e.get("quiet", 0) >= 2)
        assert 29 < 32 - first["quiet"] <= 30 and opts["reason"] == "무음 종료"
        print("initial silence ignored; actual 30-second warning window and 32-second silence stop passed", flush=True)
        c=Session(root,375)
        time.sleep(.4)
        c.run(42250,True)
        c.sender.join(timeout=240);assert not c.sender.is_alive()
        time.sleep(.3);c.command("stop")
        length,freq,_=c.finish()
        assert length>=3600 and abs(freq-375)<6,(length,freq)
        print("accelerated PCM audio seconds",length,"max child RSS bytes",resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)

    if args.faults:
        # Recovering against an active recorder must not publish a competing mix.
        interrupted = Session(root, 375)
        interrupted.run()
        time.sleep(1.4)
        attempt = [helper, "recover", str(interrupted.folder)]
        assert subprocess.run(attempt).returncode != 0
        interrupted.proc.kill()
        interrupted.proc.wait(timeout=4)
        interrupted.stop = True
        interrupted.sender.join(timeout=3)
        interrupted.host.stdin.close()
        interrupted.host.wait(timeout=4)
        track = interrupted.folder / "시스템 소리.wav"
        original = track.read_bytes()
        subprocess.run(attempt, check=True)
        assert track.read_bytes() == original
        with wave.open(str(interrupted.folder / "mix.wav")) as wav:
            assert wav.getnframes() > 12000
        print("killed live recorder: active mix locked, interrupted track recovered without changing bytes", flush=True)
        # The host stays connected but stops delivering frames before the timer expires.
        stalled = Session(root, 375, duration=4)
        stalled.run(10)
        length, _, opts = stalled.finish()
        assert any(e.get("inputState") == "stalled" for e in stalled.events)
        assert .5 < length < 1.5 and "부분 저장" in opts["reason"], (length, opts)
        print("stalled stream retained with partial stop reason", flush=True)
        zero = Session(root, 0, duration=1.5)
        zero.run()
        length, _, opts = zero.finish()
        assert length > .6 and opts["reason"] == "타이머 종료 · 시스템 소리 미검출"
        print("all-zero input retained with explicit no-signal stop reason", flush=True)

    if args.test_volume:
        import shutil
        volume = args.test_volume.resolve()
        # Refuse the user's home volume or any unbounded path.
        assert os.path.ismount(volume) and shutil.disk_usage(volume).total <= 128*1024**2
        volume_session = Session(volume, 375)
        volume_session.run()
        time.sleep(1.5)
        reserve = volume / ("QA-reserve-" + str(uuid.uuid4()))
        try:
            with reserve.open("xb") as f:
                block = bytes(1024*1024)
                while shutil.disk_usage(volume).free > 55*1024**2:
                    f.write(block)
            length, _, opts = volume_session.finish()
            assert length > .5 and "저장 공간" in opts["reason"] and "부분 저장" in opts["reason"]
            print("real low-space volume: retained original, verified partial mix", round(length,3), opts["reason"], flush=True)
        finally:
            reserve.unlink(missing_ok=True)
        import errno
        # Retry a failed final render after space is available, using only this mounted QA volume.
        damaged = volume / str(uuid.uuid4())
        damaged.mkdir()
        source = damaged / "시스템 소리.wav"
        shutil.copyfile(volume_session.folder / "시스템 소리.wav", source)
        source_bytes = source.read_bytes()
        try:
            with reserve.open("xb", buffering=0) as f:
                for unit in (1024*1024, 4096):
                    block = bytes(unit)
                    while True:
                        try:
                            f.write(block)
                        except OSError as error:
                            if error.errno != errno.ENOSPC:
                                raise
                            break
            recover = [helper, "recover", str(damaged)]
            assert subprocess.run(recover).returncode != 0 and not (damaged/"mix.wav").exists()
            assert source.read_bytes() == source_bytes
        finally:
            reserve.unlink(missing_ok=True)
        subprocess.run(recover, check=True)
        assert (damaged/"mix.wav").is_file() and source.read_bytes() == source_bytes
        print("ENOSPC on isolated image: no success mix, source byte-identical, retry succeeded", flush=True)

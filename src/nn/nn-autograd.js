/* globals Process, List, snapEquals: true, CellMorph, SpriteBubbleMorph,
   SyntaxElementMorph, TableCellMorph, XML_Serializer, WebSocketManager,
   radians */

// Scalar reverse-mode autodiff for the Neural Network tab.
//
// A forward pass through a network reports GradValues. The arithmetic
// primitives below are patched so that math on a GradValue yields another
// GradValue which remembers how it was computed. NNAutograd.backward() then
// walks that record back to the edge weights.
//
// Programs which never touch a network never create a GradValue, so every
// patched primitive falls straight through to the original.

class GradValue {
    constructor(data, parents, backwardFn) {
        this.data = data;  // the number
        this.grad = 0;  // d(root)/d(this), filled during backward
        this.parents = parents || GradValue.NO_PARENTS;
        this.backwardFn = backwardFn || null;  // pushes grad into parents
        this.edge = null;  // only on weight leaves: the NNEdgeModel (or the
        // weight inside a node) it stands for
        this.mark = 0;  // private - visit stamp used by backward
    }

    // so unpatched blocks see a plain number
    valueOf() {
        return this.data;
    }

    toString() {
        return String(this.data);
    }

    toJSON() {
        return this.data;
    }
}

GradValue.NO_PARENTS = Object.freeze([]);

const NNAutograd = {
    visitCount: 0,

    isTracked(value) {
        return value instanceof GradValue;
    },

    // the plain value, dropping the graph (lists are converted deeply)
    untracked(value) {
        if (value instanceof GradValue) {
            return value.data;
        }
        if (value instanceof List) {
            return value.map(each => NNAutograd.untracked(each));
        }
        return value;
    },

    // a weight leaf standing for the given edge (or for a weight inside a
    // node: anything with a "weight" and a "grad")
    leaf(edge) {
        const value = new GradValue(edge.weight);
        value.edge = edge;
        return value;
    },

    // private - record how "out" depends on a and b, either of which
    // may be a plain (constant) number
    link(out, a, b, da, db) {
        const trackA = a instanceof GradValue,
            trackB = b instanceof GradValue;

        if (trackA && trackB) {
            out.parents = [a, b];
            out.backwardFn = () => {
                a.grad += da * out.grad;
                b.grad += db * out.grad;
            };
        } else if (trackA) {
            out.parents = [a];
            out.backwardFn = () => {
                a.grad += da * out.grad;
            };
        } else if (trackB) {
            out.parents = [b];
            out.backwardFn = () => {
                b.grad += db * out.grad;
            };
        }
        return out;
    },

    // private
    unary(x, data, dx) {
        const out = new GradValue(data, [x]);
        out.backwardFn = () => {
            x.grad += dx * out.grad;
        };
        return out;
    },

    add(a, b) {
        return this.link(new GradValue(+a + +b), a, b, 1, 1);
    },

    sub(a, b) {
        return this.link(new GradValue(+a - +b), a, b, 1, -1);
    },

    mul(a, b) {
        const x = +a,
            y = +b;
        return this.link(new GradValue(x * y), a, b, y, x);
    },

    div(a, b) {
        const x = +a,
            y = +b;
        return this.link(new GradValue(x / y), a, b, 1 / y, -x / (y * y));
    },

    pow(a, b) {
        const x = +a,
            y = +b,
            result = Math.pow(x, y),
            da = y === 0 ? 0 : y * Math.pow(x, y - 1),
            db = x > 0 ? result * Math.log(x) : 0;
        return this.link(new GradValue(result), a, b, da, db);
    },

    neg(x) {
        return this.unary(x, -x.data, -1);
    },

    abs(x) {
        return this.unary(x, Math.abs(x.data), Math.sign(x.data));
    },

    sqrt(x) {
        const root = Math.sqrt(x.data);
        return this.unary(x, root, 1 / (2 * root));
    },

    ln(x) {
        return this.unary(x, Math.log(x.data), 1 / x.data);
    },

    exp(x) {
        const result = Math.exp(x.data);
        return this.unary(x, result, result);
    },

    // Snap's trig functions take degrees
    sin(x) {
        const rad = radians(x.data);
        return this.unary(x, Math.sin(rad), (Math.PI / 180) * Math.cos(rad));
    },

    cos(x) {
        const rad = radians(x.data);
        return this.unary(x, Math.cos(rad), -(Math.PI / 180) * Math.sin(rad));
    },

    // Lists: the values which flow through a network are numbers or lists
    // (of lists...) of numbers. The functions below work on either, item
    // by item, the way Snap's own blocks do ("hyper blocks"): a number is
    // combined with every item of a list, and two lists item with item,
    // as far as the shorter one goes.

    // private
    map(fn, a) {
        return a instanceof List ? a.map(each => this.map(fn, each)) : fn(a);
    },

    // private
    zip(fn, a, b) {
        if (a instanceof List && b instanceof List) {
            const these = a.itemsArray(),
                those = b.itemsArray(),
                result = [];
            for (let i = 0; i < Math.min(these.length, those.length); i += 1) {
                result.push(this.zip(fn, these[i], those[i]));
            }
            return new List(result);
        }
        if (a instanceof List) {
            return a.map(each => this.zip(fn, each, b));
        }
        if (b instanceof List) {
            return b.map(each => this.zip(fn, a, each));
        }
        return fn(a, b);
    },

    // a (tracked or plain) weight times a value
    scale(weight, value) {
        return this.zip(
            (a, b) => a instanceof GradValue || b instanceof GradValue ?
                this.mul(a, b) : +a * +b,
            weight,
            value
        );
    },

    // sum of an array of plain and/or tracked numbers, or lists of them
    sum(values) {
        return values.reduce(
            (total, value) => this.zip(
                (a, b) => a instanceof GradValue || b instanceof GradValue ?
                    this.add(a, b) : +a + +b,
                total,
                value
            ),
            0
        );
    },

    relu(value) {
        return this.map(x => {
            if (!(x instanceof GradValue)) {
                return +x > 0 ? +x : 0;
            }
            return x.data > 0 ? x : 0;
        }, value);
    },

    sigmoid(value) {
        return this.map(x => {
            const result = 1 / (1 + Math.exp(-x));
            if (!(x instanceof GradValue)) {
                return result;
            }
            return this.unary(x, result, result * (1 - result));
        }, value);
    },

    // Compute d(root)/d(v) for everything root was computed from, then add
    // each weight leaf's share to the gradient of the edge it stands for.
    // The same edge can have many leaves (one per forward pass feeding the
    // root); their contributions add up. Callers are responsible for
    // resetting the edges' gradients beforehand.
    backward(root) {
        if (!(root instanceof GradValue)) {
            return;
        }

        // topological sort, iteratively: a recursive one overflows the
        // stack on long chains such as a loss summed over many samples
        const stamp = (this.visitCount += 1),
            order = [],
            stack = [root],
            cursor = [0];
        let top, value, parent;

        root.mark = stamp;
        root.grad = 0;
        while (stack.length) {
            top = stack.length - 1;
            value = stack[top];
            if (cursor[top] < value.parents.length) {
                parent = value.parents[cursor[top]];
                cursor[top] += 1;
                if (parent.mark !== stamp) {
                    parent.mark = stamp;
                    parent.grad = 0;
                    stack.push(parent);
                    cursor.push(0);
                }
            } else {
                stack.pop();
                cursor.pop();
                order.push(value);
            }
        }

        root.grad = 1;
        for (let i = order.length - 1; i >= 0; i -= 1) {
            value = order[i];
            if (value.backwardFn) {
                value.backwardFn();
            }
            if (value.edge) {
                value.edge.grad += value.grad;
            }
        }
    }
};

// Patched arithmetic primitives ////////////////////////////////////////
//
// hyperDyadic, reportListAggregation, "sum" and "combine" all bottom out
// in these, which covers list math as well.

(function () {
    const proto = Process.prototype;

    function patchDyadic(selector, operation) {
        const original = proto[selector];
        proto[selector] = function (a, b) {
            if (a instanceof GradValue || b instanceof GradValue) {
                return operation(a, b);
            }
            return original.call(this, a, b);
        };
        proto[selector].original = original;
    }

    patchDyadic('reportBasicSum', (a, b) => NNAutograd.add(a, b));
    patchDyadic('reportBasicDifference', (a, b) => NNAutograd.sub(a, b));
    patchDyadic('reportBasicProduct', (a, b) => NNAutograd.mul(a, b));
    patchDyadic('reportBasicQuotient', (a, b) => NNAutograd.div(a, b));
    patchDyadic('reportBasicPower', (a, b) => NNAutograd.pow(a, b));

    // min and max pass the chosen argument through unchanged, so it gets
    // a local derivative of 1 and the other one gets 0
    patchDyadic('reportBasicMin', (a, b) => {
        const x = +a,
            y = +b;
        if (isNaN(x) || isNaN(y)) {
            return proto.reportBasicMin.original(
                NNAutograd.untracked(a),
                NNAutograd.untracked(b)
            );
        }
        if (x < y) {
            return a instanceof GradValue ? a : x;
        }
        return b instanceof GradValue ? b : y;
    });
    patchDyadic('reportBasicMax', (a, b) => {
        const x = +a,
            y = +b;
        if (isNaN(x) || isNaN(y)) {
            return proto.reportBasicMax.original(
                NNAutograd.untracked(a),
                NNAutograd.untracked(b)
            );
        }
        if (x > y) {
            return a instanceof GradValue ? a : x;
        }
        return b instanceof GradValue ? b : y;
    });

    const reportMonadic = proto.reportMonadic;
    proto.reportMonadic = function (fname, n) {
        if (n instanceof GradValue) {
            switch (this.inputOption(fname)) {
            case 'neg':
                return NNAutograd.neg(n);
            case 'abs':
                return NNAutograd.abs(n);
            case 'sqrt':
                return NNAutograd.sqrt(n);
            case 'ln':
                return NNAutograd.ln(n);
            case 'e^':
                return NNAutograd.exp(n);
            case 'sin':
                return NNAutograd.sin(n);
            case 'cos':
                return NNAutograd.cos(n);
            case 'id':
                return n;
            default:
                // everything else sees a plain number and drops the graph
                return reportMonadic.call(this, fname, n.data);
            }
        }
        return reportMonadic.call(this, fname, n);
    };
    proto.reportMonadic.original = reportMonadic;

    // Places that must recognize a GradValue ///////////////////////////

    const reportTypeOf = proto.reportTypeOf;
    proto.reportTypeOf = function (thing) {
        if (thing instanceof GradValue) {
            return 'number';
        }
        return reportTypeOf.call(this, thing);
    };

    const equals = snapEquals;
    snapEquals = function (a, b) {
        return equals(
            a instanceof GradValue ? a.data : a,
            b instanceof GradValue ? b.data : b
        );
    };

    // watchers, list cells, speech bubbles, result bubbles and table views
    // show the number

    function showData(proto, selector, argIndex) {
        const original = proto[selector];
        proto[selector] = function () {
            if (arguments[argIndex] instanceof GradValue) {
                arguments[argIndex] = arguments[argIndex].data;
            }
            return original.apply(this, arguments);
        };
    }

    const createContents = CellMorph.prototype.createContents;
    CellMorph.prototype.createContents = function () {
        const contents = this.contents;
        if (contents instanceof GradValue) {
            this.contents = contents.data;
            try {
                return createContents.call(this);
            } finally {
                this.contents = contents;
            }
        }
        return createContents.call(this);
    };

    showData(SpriteBubbleMorph.prototype, 'dataAsMorph', 0);
    showData(SyntaxElementMorph.prototype, 'showBubble', 0);
    showData(TableCellMorph.prototype, 'dataRepresentation', 0);

    // saving variables and lists stores the number (CSV and JSON export
    // go through toString and toJSON)

    const store = XML_Serializer.prototype.store;
    XML_Serializer.prototype.store = function (object, mediaID) {
        if (object instanceof GradValue) {
            return this.format('<l>$</l>', object.data);
        }
        return store.call(this, object, mediaID);
    };

    // so does sending a message (lists go through the serializer above)

    if (typeof WebSocketManager !== 'undefined') {
        const serializeMessage = WebSocketManager.prototype.serializeMessage;
        WebSocketManager.prototype.serializeMessage = function (message) {
            const content = message.content;
            if (content) {
                Object.keys(content).forEach(field => {
                    if (content[field] instanceof GradValue) {
                        content[field] = content[field].data;
                    }
                });
            }
            return serializeMessage.call(this, message);
        };
    }
})();

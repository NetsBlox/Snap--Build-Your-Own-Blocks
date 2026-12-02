/* globals GradValue, NNAutograd, localize, List */

// Model layer for the Neural Network tab.
//
// Nothing in here depends on morphs: the morphs in nn.js are a view of
// these objects, and evaluation, gradients, blocks and saving work against
// them only. Every structural edit goes through one of the methods below
// so that it can later be wrapped in a collaborative, undoable action.

function nnMessage(template) {
    // localize the template, then fill in %1, %2, ...
    const args = arguments;
    return (typeof localize === 'function' ? localize(template) : template)
        .replace(/%(\d)/g, (match, index) => args[+index]);
}

class NNEdgeModel {
    constructor(id, from, to, weight) {
        this.id = id;
        this.from = from;  // node ids; data flows from -> to
        this.to = to;
        this.weight = weight;  // plain number, the stored parameter
        this.grad = 0;  // plain number, last computed gradient
        // A fixed edge is not trained: its weight is a constant, which is
        // not among the weights and gradients of the network.
        this.fixed = false;
    }
}

// Weights which live inside a node rather than on an edge. A custom node's
// script declares them, by name, with the "node weights" block. Every node
// has its own.
class NNNodeWeights {
    constructor(name, shape, values) {
        this.name = name;
        this.shape = shape.slice();  // size of each dimension, [] = one number
        // one per number, row by row. Each one is a parameter like an edge:
        // a plain "weight" and its last computed gradient, "grad".
        this.cells = values.map(weight => ({weight, grad: 0}));
    }

    hasShape(shape) {
        return shape.length === this.shape.length &&
            shape.every((size, i) => size === this.shape[i]);
    }

    values() {
        return this.cells.map(cell => cell.weight);
    }

    // e.g. "3 x 3", or "" for a single number
    describeShape() {
        return this.shape.join(' x ');
    }

    // how many numbers there are in the given shape
    static sizeOf(shape) {
        return shape.reduce((size, each) => size * each, 1);
    }

    // answer the sizes as whole numbers, or raise an error
    static asShape(sizes) {
        const shape = sizes.map(size =>
            size === '' || size === null || typeof size === 'boolean' ?
                NaN : +size
        );
        if (shape.some(size => !Number.isInteger(size) || size < 1)) {
            throw new Error(nnMessage(
                'The size of node weights must be whole numbers above 0'
            ));
        }
        if (NNNodeWeights.sizeOf(shape) > NNNodeWeights.MAX_SIZE) {
            throw new Error(nnMessage(
                'A node can have at most %1 weights of one name',
                NNNodeWeights.MAX_SIZE
            ));
        }
        return shape;
    }
}

NNNodeWeights.MAX_SIZE = 10000;

class NNNode {
    constructor(id, type, position, definition) {
        this.id = id;
        this.type = type;
        this.index = null;  // order among inputs/outputs (1-based)
        this.definition = definition || null;  // only for 'custom'
        this.position = position || {x: 0, y: 0};  // canvas coordinates
        this.weights = new Map();  // name -> NNNodeWeights, as declared
        // Nodes can be stacked like playing cards (see stackNodes): those
        // with the same stack id are moved and selected together
        this.stack = null;
    }

    // all the parameters inside of me
    weightCells() {
        const cells = [];
        this.weights.forEach(weights => cells.push(...weights.cells));
        return cells;
    }

    hasInputPort() {
        return NNNode.TYPES[this.type].input;
    }

    hasOutputPort() {
        return NNNode.TYPES[this.type].output;
    }

    isIndexed() {
        return this.type === 'input' || this.type === 'output';
    }

    typeName() {
        return this.type === 'custom' ?
            this.definition.name : NNNode.TYPES[this.type].name;
    }

    // the name shown on the node and used in error messages
    label() {
        return this.typeName() + ' ' + (this.isIndexed() ? this.index : this.id);
    }
}

NNNode.TYPES = {
    input: {name: 'Input', input: false, output: true},
    output: {name: 'Output', input: true, output: false},
    sum: {name: 'Sum', input: true, output: true},
    relu: {name: 'ReLU', input: true, output: true},
    sigmoid: {name: 'Sigmoid', input: true, output: true},
    custom: {name: 'Custom', input: true, output: true}
};

// built-in node functions: weighted inputs (an array) -> output
NNNode.BUILT_INS = {
    sum: inputs => NNAutograd.sum(inputs),
    relu: inputs => NNAutograd.relu(NNAutograd.sum(inputs)),
    sigmoid: inputs => NNAutograd.sigmoid(NNAutograd.sum(inputs))
};

// A custom node type whose function is a block script. It wraps a
// CustomBlockDefinition (a reporter with the single list input "inputs")
// which is edited in the regular block editor but never shown in a palette.
class NNNodeDefinition {
    constructor(name, blockDefinition) {
        this.name = name;
        this.definition = blockDefinition;
        blockDefinition.isNNNode = true;
        blockDefinition.isGlobal = true;
        blockDefinition.type = 'reporter';
        blockDefinition.category = 'nn';
        blockDefinition.spec = NNNodeDefinition.specFor(name);
    }

    static specFor(name) {
        return name + ' %\'inputs\'';
    }

    static nameFromSpec(spec) {
        return spec.replace(/\s*%'[^']*'\s*$/, '');
    }

    // an error message if the name cannot be used, else null
    static invalidName(name) {
        if (!name) {
            return nnMessage('A node needs a name');
        }
        if (/[%$']/.test(name)) {
            return nnMessage('Node names cannot contain %1', '% $ \'');
        }
        return null;
    }

    get body() {
        return this.definition.body;
    }

    inputNames() {
        return this.definition.inputNames();
    }
}

// scripts (as project XML) for new definitions and for "edit a copy"
NNNodeDefinition.SCRIPTS = (function () {
    const sum = '<block s="reportVariadicSum"><block var="inputs"/></block>',
        report = expression =>
            '<script><block s="doReport">' + expression + '</block></script>';

    return {
        sum: report(sum),
        relu: report(  // (works for lists as well, unlike "if")
            '<block s="reportVariadicMax"><list>' + sum + '<l>0</l></list></block>'
        ),
        sigmoid: report(
            '<block s="reportQuotient"><l>1</l>' +
                '<block s="reportVariadicSum"><list><l>1</l>' +
                    '<block s="reportMonadic"><l><option>e^</option></l>' +
                        '<block s="reportMonadic"><l><option>neg</option></l>' +
                            sum +
                        '</block>' +
                    '</block>' +
                '</list></block>' +
            '</block>'
        )
    };
})();

class NeuralNetwork {
    constructor(name) {
        this.name = name;
        this.nodes = new Map();  // nodeId -> NNNode
        this.edges = new Map();  // edgeId -> NNEdgeModel, in weight order
        this.nextId = 1;  // counter for stable ids

        // bumped on every change so that views know when to redraw
        this.version = 0;  // nodes, edges, positions
        this.weightsVersion = 0;  // weights only

        this.cache = null;  // topological order & incoming edges
    }

    // private
    changed() {
        this.cache = null;
        this.version += 1;
    }

    isEmpty() {
        return this.nodes.size === 0;
    }

    // loading //////////////////////////////////////////////////////////

    // re-create a saved node or edge as is; answer null if it is invalid

    restoreNode(id, type, index, position, definition, stack) {
        if (!NNNode.TYPES[type] || this.nodes.has(id) || isNaN(id) ||
                (type === 'custom' && !definition)) {
            return null;
        }
        const node = new NNNode(id, type, position, definition);
        node.stack = stack || null;
        if (node.stack !== null) {  // stack ids come from the same counter
            this.nextId = Math.max(this.nextId, node.stack + 1);
        }
        if (node.isIndexed()) {
            node.index = index || this.nodesOfType(type).length + 1;
        }
        this.nodes.set(id, node);
        this.nextId = Math.max(this.nextId, id + 1);
        this.changed();
        return node;
    }

    restoreNodeWeights(nodeId, name, shape, values) {
        const node = this.nodes.get(nodeId);

        if (!node || !name || node.weights.has(name) ||
                shape.some(size => !Number.isInteger(size) || size < 1) ||
                NNNodeWeights.sizeOf(shape) !== values.length ||
                values.length > NNNodeWeights.MAX_SIZE ||
                values.some(isNaN)) {
            return null;
        }
        const weights = new NNNodeWeights(name, shape, values);
        node.weights.set(name, weights);
        this.changed();
        return weights;
    }

    restoreEdge(id, fromId, toId, weight, fixed) {
        const from = this.nodes.get(fromId),
            to = this.nodes.get(toId);

        if (!from || !to || from === to || isNaN(id) || isNaN(weight) ||
                this.edges.has(id) || this.nodes.has(id) ||
                !from.hasOutputPort() || !to.hasInputPort() ||
                this.edgeBetween(fromId, toId) || this.reaches(toId, fromId)) {
            return null;
        }
        const edge = new NNEdgeModel(id, fromId, toId, weight);
        edge.fixed = !!fixed;
        this.edges.set(id, edge);
        this.nextId = Math.max(this.nextId, id + 1);
        this.changed();
        return edge;
    }

    // snapshots and patches ////////////////////////////////////////////
    //
    // Edits made in the editor are actions (see actions-ext.js), which can
    // be undone and are shared with collaborators. An action carries a
    // patch: the difference between the network before and after the edit,
    // field by field, as plain data. The patch the other way around undoes
    // it. A patch only names what the edit changed, so undoing an edit
    // leaves alone what happened since, such as the training of weights.

    // all of me as plain data
    snapshot() {
        return {
            name: this.name,
            nextId: this.nextId,
            nodes: Array.from(this.nodes.values()).map(node => ({
                id: node.id,
                type: node.type,
                index: node.index,
                def: node.definition ? node.definition.name : null,
                x: node.position.x,
                y: node.position.y,
                stack: node.stack,
                weights: Array.from(node.weights.values()).map(weights => ({
                    name: weights.name,
                    shape: weights.shape.slice(),
                    values: weights.values()
                }))
            })),
            edges: Array.from(this.edges.values()).map(edge => ({
                id: edge.id,
                from: edge.from,
                to: edge.to,
                weight: edge.weight,
                fixed: edge.fixed
            }))
        };
    }

    // definitionNamed(name) answers the custom node type of that name
    static fromSnapshot(snapshot, definitionNamed) {
        const network = new NeuralNetwork(snapshot.name);

        network.applyPatch({
            nextId: snapshot.nextId,
            nodes: {set: snapshot.nodes},
            edges: {set: snapshot.edges}
        }, definitionNamed);
        return network;
    }

    // a copy to try an edit on
    copy() {
        const definitions = new Map();

        this.nodes.forEach(node => {
            if (node.definition) {
                definitions.set(node.definition.name, node.definition);
            }
        });
        return NeuralNetwork.fromSnapshot(
            this.snapshot(),
            name => definitions.get(name) || this.definitionNamed(name)
        );
    }

    // What turns the network of the first snapshot into that of the second
    // one, or null if they are the same
    static diff(before, after) {
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b),
            // the changes to a list of records with ids
            records = (old, now) => {
                const was = new Map(old.map(record => [record.id, record])),
                    is = new Map(now.map(record => [record.id, record])),
                    remove = old.filter(record => !is.has(record.id))
                        .map(record => record.id),
                    set = [];

                now.forEach(record => {
                    const previous = was.get(record.id);
                    if (!previous) {
                        set.push(record);
                    } else if (!same(previous, record)) {
                        const fields = {id: record.id};
                        Object.keys(record).forEach(key => {
                            if (!same(previous[key], record[key])) {
                                fields[key] = record[key];
                            }
                        });
                        set.push(fields);
                    }
                });
                // The order only needs saying if it is not the old one
                // followed by what is new
                const expected = old.filter(record => is.has(record.id))
                        .concat(now.filter(record => !was.has(record.id)))
                        .map(record => record.id),
                    order = now.map(record => record.id),
                    changes = {};

                if (remove.length) {
                    changes.remove = remove;
                }
                if (set.length) {
                    changes.set = set;
                }
                if (!same(expected, order)) {
                    changes.order = order;
                }
                return Object.keys(changes).length ? changes : null;
            },
            patch = {},
            nodes = records(before.nodes, after.nodes),
            edges = records(before.edges, after.edges);

        if (nodes) {
            patch.nodes = nodes;
        }
        if (edges) {
            patch.edges = edges;
        }
        if (Object.keys(patch).length && before.nextId !== after.nextId) {
            patch.nextId = after.nextId;
        }
        return Object.keys(patch).length ? patch : null;
    }

    // Change me as the patch says. It may come from a collaborator or from
    // an old recording, so whatever does not fit me (any more) is skipped.
    applyPatch(patch, definitionNamed) {
        const reorder = (map, order) => {
            const entries = new Map(map);
            map.clear();
            order.forEach(id => {
                if (entries.has(id)) {
                    map.set(id, entries.get(id));
                    entries.delete(id);
                }
            });
            entries.forEach((value, id) => map.set(id, value));
        };
        const nodes = patch.nodes || {},
            edges = patch.edges || {};

        (nodes.remove || []).forEach(id => this.nodes.delete(id));
        (nodes.set || []).forEach(record => {
            let node = this.nodes.get(record.id);

            if (!node) {
                const definition = record.def && definitionNamed ?
                    definitionNamed(record.def) : null;
                if (!NNNode.TYPES[record.type] || this.edges.has(record.id) ||
                        (record.type === 'custom' && !definition)) {
                    return;
                }
                node = new NNNode(record.id, record.type, null, definition);
                this.nodes.set(node.id, node);
            }
            if ('index' in record) {
                node.index = record.index;
            }
            if ('stack' in record) {
                node.stack = record.stack || null;
            }
            if ('x' in record || 'y' in record) {
                node.position = {
                    x: 'x' in record ? record.x : node.position.x,
                    y: 'y' in record ? record.y : node.position.y
                };
            }
            if (record.weights) {
                node.weights = new Map(record.weights.map(weights => [
                    weights.name,
                    new NNNodeWeights(weights.name, weights.shape, weights.values)
                ]));
            }
        });
        if (nodes.order) {
            reorder(this.nodes, nodes.order);
        }

        (edges.remove || []).forEach(id => this.edges.delete(id));
        (edges.set || []).forEach(record => {
            let edge = this.edges.get(record.id);

            if (!edge) {
                if (this.nodes.has(record.id) || isNaN(record.weight)) {
                    return;
                }
                edge = new NNEdgeModel(
                    record.id,
                    record.from,
                    record.to,
                    +record.weight
                );
                this.edges.set(edge.id, edge);
            }
            if ('weight' in record && !isNaN(record.weight)) {
                edge.weight = +record.weight;
            }
            if ('fixed' in record) {
                edge.fixed = !!record.fixed;
                edge.grad = edge.fixed ? 0 : edge.grad;
            }
        });
        if (edges.order) {
            reorder(this.edges, edges.order);
        }
        // no edge without both of its nodes
        Array.from(this.edges.values()).forEach(edge => {
            if (!this.nodes.has(edge.from) || !this.nodes.has(edge.to)) {
                this.edges.delete(edge.id);
            }
        });

        this.dissolveLoneStacks();
        let highest = 0;
        this.nodes.forEach((node, id) => highest = Math.max(
            highest,
            id,
            node.stack || 0
        ));
        this.edges.forEach((edge, id) => highest = Math.max(highest, id));
        this.nextId = Math.max(patch.nextId || this.nextId, highest + 1);
        this.changed();
        this.weightsVersion += 1;
    }

    // private - for copy(): my workspace's way of finding node types, if
    // it has given me one
    definitionNamed() {
        return null;
    }

    // nodes ////////////////////////////////////////////////////////////

    addNode(type, position, definition) {
        if (!NNNode.TYPES[type]) {
            throw new Error(nnMessage('Unknown node type "%1"', type));
        }
        if (type === 'custom' && !definition) {
            throw new Error(nnMessage('A custom node needs a definition'));
        }
        const node = new NNNode(this.nextId, type, position, definition);
        this.nextId += 1;
        if (node.isIndexed()) {
            node.index = this.nodesOfType(type).length + 1;
        }
        this.nodes.set(node.id, node);
        this.changed();
        return node;
    }

    removeNode(id) {
        const node = this.nodes.get(id);
        if (!node) {
            return null;
        }
        const edges = Array.from(this.edges.values())
            .filter(edge => edge.from === id || edge.to === id);

        edges.forEach(edge => this.edges.delete(edge.id));
        this.nodes.delete(id);
        this.dissolveLoneStacks();
        if (node.isIndexed()) {  // keep the indices contiguous
            this.nodesOfType(node.type).forEach((each, i) => {
                each.index = i + 1;
            });
        }
        this.changed();
        return {node, edges};
    }

    moveNode(id, position) {
        const node = this.nodes.get(id);
        if (node) {
            node.position = {x: position.x, y: position.y};
            this.changed();
        }
    }

    // several nodes at once //////////////////////////////////////////

    // Copy the given nodes: their types, the weights inside of them, and
    // the edges among them (with their weights). The copies are placed
    // the given distance away. Answers the new nodes.
    duplicateNodes(ids, offset) {
        const originals = ids.map(id => this.nodes.get(id)).filter(node => node),
            copies = new Map();  // id of the original -> its copy

        originals.forEach(node => {
            const copy = this.addNode(
                node.type,
                {
                    x: node.position.x + (offset ? offset.x : 0),
                    y: node.position.y + (offset ? offset.y : 0)
                },
                node.definition
            );
            node.weights.forEach(weights => copy.weights.set(
                weights.name,
                new NNNodeWeights(weights.name, weights.shape, weights.values())
            ));
            copies.set(node.id, copy);
        });
        // copies of nodes of a stack make a stack of their own
        const stacks = new Map();  // id of the original stack -> of the copy
        originals.forEach(node => {
            if (node.stack !== null) {
                if (!stacks.has(node.stack)) {
                    stacks.set(node.stack, this.nextId);
                    this.nextId += 1;
                }
                copies.get(node.id).stack = stacks.get(node.stack);
            }
        });
        this.dissolveLoneStacks();
        Array.from(this.edges.values()).forEach(edge => {
            if (copies.has(edge.from) && copies.has(edge.to)) {
                this.addEdge(
                    copies.get(edge.from).id,
                    copies.get(edge.to).id,
                    edge.weight
                ).fixed = edge.fixed;
            }
        });
        this.changed();
        this.weightsVersion += 1;
        return Array.from(copies.values());
    }

    // The given nodes as layers: the columns they are standing in, from
    // left to right, each from top to bottom. Nodes are in the same column
    // if they are less than the given distance apart sideways.
    layersOf(ids, distance) {
        const nodes = ids.map(id => this.nodes.get(id)).filter(node => node)
                .sort((a, b) => a.position.x - b.position.x),
            layers = [];
        let previous = null;

        nodes.forEach(node => {
            if (!previous ||
                    node.position.x - previous.position.x >= (distance || 50)) {
                layers.push([]);
            }
            layers[layers.length - 1].push(node);
            previous = node;
        });
        layers.forEach(layer =>
            layer.sort((a, b) => a.position.y - b.position.y)
        );
        return layers;
    }

    // Connect every one of the given nodes to every one in the next layer
    // (see layersOf) which it can be connected to and is not yet. Answers
    // the new edges.
    connectDensely(ids, distance) {
        const layers = this.layersOf(ids, distance),
            edges = [];

        layers.slice(0, -1).forEach((layer, i) => {
            layer.forEach(from => layers[i + 1].forEach(to => {
                if (from.hasOutputPort() && to.hasInputPort() &&
                        !this.edgeBetween(from.id, to.id) &&
                        !this.reaches(to.id, from.id)) {
                    edges.push(this.addEdge(from.id, to.id));
                }
            }));
        });
        return edges;
    }

    // Remove the edges among the given nodes. A single node loses all of
    // its edges. Answers the removed edges.
    disconnect(ids) {
        const chosen = new Set(ids),
            edges = Array.from(this.edges.values()).filter(edge =>
                chosen.size === 1 ?
                    chosen.has(edge.from) || chosen.has(edge.to)
                    : chosen.has(edge.from) && chosen.has(edge.to)
            );

        edges.forEach(edge => this.removeEdge(edge.id));
        return edges;
    }

    // tidying up ///////////////////////////////////////////////////////

    // All my nodes as layers, the way the data flows: the inputs first,
    // every other node one layer after the last of the nodes it gets its
    // inputs from, and the outputs together at the end.
    layers() {
        const {order, incoming} = this.plan(),
            hasInputs = this.inputNodes().length > 0,
            depth = new Map(),
            layers = [];
        let last = 0;

        order.forEach(node => {
            const sources = incoming.get(node.id)
                .map(edge => depth.get(edge.from));
            let layer;

            if (node.type === 'input') {
                layer = 0;
            } else if (sources.length) {
                layer = Math.max(...sources) + 1;
            } else {  // nothing leads here: not among the inputs
                layer = hasInputs ? 1 : 0;
            }
            depth.set(node.id, layer);
            if (node.type !== 'output') {
                last = Math.max(last, layer);
            }
        });
        order.forEach(node => {
            const layer = node.type === 'output' ? last + 1 : depth.get(node.id);
            layers[layer] = layers[layer] || [];
            layers[layer].push(node);
        });
        return layers.filter(layer => layer && layer.length);
    }

    // private - layers(), but with all the nodes of a stack in the first
    // layer one of them is in (the stack stays a stack)
    layersKeepingStacks() {
        const layers = this.layers(),
            home = new Map();  // stack id -> index of its layer

        layers.forEach((layer, i) => layer.forEach(node => {
            if (node.stack !== null && !home.has(node.stack)) {
                home.set(node.stack, i);
            }
        }));
        const result = layers.map(() => []);
        layers.forEach((layer, i) => layer.forEach(node => {
            result[node.stack === null ? i : home.get(node.stack)].push(node);
        }));
        return result.filter(layer => layer.length);
    }

    // Stand my nodes in columns, one for each layer, each centered on the
    // tallest one. Inputs and outputs are in the order of their indices.
    // The other nodes are placed near the nodes they get their inputs
    // from, to keep the edges from crossing, and otherwise stay in the
    // order they were in from top to bottom.
    arrange(metrics) {
        const {size, columnGap, rowGap, left, top} = Object.assign(
                {size: 100, columnGap: 150, rowGap: 30, left: 40, top: 60},
                metrics
            ),
            {incoming} = this.plan(),
            offset = NeuralNetwork.STACK_OFFSET,
            itemHeight = item => size + offset.y * (item.length - 1),
            layers = this.layersKeepingStacks(),
            tallest = Math.max(0, ...layers.map(layer => this.stackedItems(layer)
                .reduce((sum, item) => sum + itemHeight(item) + rowGap, -rowGap))),
            middle = new Map(),  // nodeId -> where its middle goes, vertically
            wasAt = node => node.position.y,
            average = numbers =>
                numbers.reduce((sum, each) => sum + each, 0) / numbers.length;

        layers.forEach((layer, column) => {
            const pull = new Map();  // nodeId -> the middle of its sources

            layer.forEach(node => {
                const sources = incoming.get(node.id)
                    .map(edge => middle.get(edge.from));
                pull.set(node.id, sources.length ? average(sources) : null);
            });
            layer.sort((a, b) => {
                if (a.isIndexed() && b.isIndexed() && a.type === b.type) {
                    return a.index - b.index;
                }
                if (a.isIndexed() !== b.isIndexed()) {
                    return a.isIndexed() ? -1 : 1;
                }
                const pullA = pull.get(a.id),
                    pullB = pull.get(b.id);
                if (pullA !== null && pullB !== null && pullA !== pullB) {
                    return pullA - pullB;
                }
                if ((pullA === null) !== (pullB === null)) {
                    return pullA === null ? 1 : -1;
                }
                return wasAt(a) - wasAt(b) || a.id - b.id;
            });
            const items = this.stackedItems(layer),
                height = items.reduce(
                    (sum, item) => sum + itemHeight(item) + rowGap,
                    -rowGap
                );
            let y = top + (tallest - height) / 2;

            items.forEach(item => {
                item.forEach((node, i) => {
                    const at = y + offset.y * i;
                    middle.set(node.id, at + size / 2);
                    node.position = {
                        x: left + (size + columnGap) * column + offset.x * i,
                        y: Math.round(at)
                    };
                });
                y += itemHeight(item) + rowGap;
            });
        });
        this.changed();
    }

    // private - the nodes of a layer as they are placed: a node on its own,
    // or all those of a stack (in the place of the first of them)
    stackedItems(layer) {
        const items = [],
            stacks = new Map();  // stack id -> its item

        layer.forEach(node => {
            if (node.stack === null) {
                items.push([node]);
            } else if (stacks.has(node.stack)) {
                stacks.get(node.stack).push(node);
            } else {
                const item = [node];
                stacks.set(node.stack, item);
                items.push(item);
            }
        });
        return items;
    }

    // stacks /////////////////////////////////////////////////////////////
    //
    // A stack shows several nodes on top of each other, each a little below
    // the one before, like a fanned out hand of playing cards. It keeps the
    // canvas of a big network tidy. Each node is still a node of its own:
    // only where they are is tied together. (The offset leaves the ports
    // of every node free.)

    // the nodes of a stack, from the back to the front
    stackMembers(stack) {
        return Array.from(this.nodes.values())
            .filter(node => stack !== null && node.stack === stack)
            .sort((a, b) => a.position.y - b.position.y ||
                a.position.x - b.position.x || a.id - b.id);
    }

    // the given nodes together with all the others in their stacks
    withStacks(ids) {
        const result = new Set();

        ids.forEach(id => {
            const node = this.nodes.get(id);
            if (!node) {
                return;
            }
            result.add(id);
            if (node.stack !== null) {
                this.stackMembers(node.stack).forEach(each => result.add(each.id));
            }
        });
        return Array.from(result);
    }

    // Put the given nodes (and the others in their stacks) on one stack,
    // where the one that is highest up is. Answers the stack's id.
    stackNodes(ids) {
        const nodes = this.withStacks(ids).map(id => this.nodes.get(id))
                .sort((a, b) => a.position.y - b.position.y ||
                    a.position.x - b.position.x || a.id - b.id),
            offset = NeuralNetwork.STACK_OFFSET;

        if (nodes.length < 2) {
            return null;
        }
        const stack = this.nextId,
            anchor = nodes[0].position;

        this.nextId += 1;
        nodes.forEach((node, i) => {
            node.stack = stack;
            node.position = {
                x: anchor.x + offset.x * i,
                y: anchor.y + offset.y * i
            };
        });
        this.changed();
        return stack;
    }

    // Take apart the stacks of the given nodes, laying out each one's
    // nodes in a column, the given distance apart. Answers the nodes.
    unstackNodes(ids, distance) {
        const stacks = new Set(),
            freed = [];

        ids.forEach(id => {
            const node = this.nodes.get(id);
            if (node && node.stack !== null) {
                stacks.add(node.stack);
            }
        });
        stacks.forEach(stack => {
            const members = this.stackMembers(stack),
                anchor = members[0].position;
            members.forEach((node, i) => {
                node.stack = null;
                node.position = {x: anchor.x, y: anchor.y + (distance || 120) * i};
                freed.push(node);
            });
        });
        if (freed.length) {
            this.changed();
        }
        return freed;
    }

    // private - a stack of one is no stack
    dissolveLoneStacks() {
        const counts = new Map();

        this.nodes.forEach(node => {
            if (node.stack !== null) {
                counts.set(node.stack, (counts.get(node.stack) || 0) + 1);
            }
        });
        this.nodes.forEach(node => {
            if (node.stack !== null && counts.get(node.stack) < 2) {
                node.stack = null;
            }
        });
    }

    // move an input or output to the given place among its peers
    setNodeIndex(id, index) {
        const node = this.nodes.get(id);
        if (!node || !node.isIndexed()) {
            return;
        }
        const peers = this.nodesOfType(node.type).filter(each => each !== node),
            place = Math.max(1, Math.min(peers.length + 1, Math.round(+index) || 1));

        peers.splice(place - 1, 0, node);
        peers.forEach((each, i) => {
            each.index = i + 1;
        });
        this.changed();
    }

    // private - sorted by index for inputs and outputs
    nodesOfType(type) {
        return Array.from(this.nodes.values())
            .filter(node => node.type === type)
            .sort((a, b) => a.index - b.index);
    }

    inputNodes() {
        return this.nodesOfType('input');
    }

    outputNodes() {
        return this.nodesOfType('output');
    }

    usesDefinition(definition) {
        return Array.from(this.nodes.values())
            .some(node => node.definition === definition);
    }

    // edges ////////////////////////////////////////////////////////////

    // new edges go to the end of the weight order, which never changes
    // when other edges are added or removed
    addEdge(fromId, toId, weight) {
        const from = this.nodes.get(fromId),
            to = this.nodes.get(toId);

        if (!from || !to) {
            throw new Error(nnMessage('Cannot connect a missing node'));
        }
        if (from === to) {
            throw new Error(nnMessage('A node cannot connect to itself'));
        }
        if (!from.hasOutputPort()) {
            throw new Error(nnMessage('%1 has no output to connect', from.label()));
        }
        if (!to.hasInputPort()) {
            throw new Error(nnMessage('%1 has no input to connect to', to.label()));
        }
        if (this.edgeBetween(fromId, toId)) {
            throw new Error(nnMessage('These nodes are already connected'));
        }
        if (this.reaches(toId, fromId)) {
            throw new Error(nnMessage('That connection would create a loop'));
        }

        const edge = new NNEdgeModel(
            this.nextId,
            fromId,
            toId,
            weight === undefined || weight === null ?
                NeuralNetwork.randomWeight() : +weight
        );
        this.nextId += 1;
        this.edges.set(edge.id, edge);
        this.changed();
        return edge;
    }

    removeEdge(id) {
        const edge = this.edges.get(id);
        if (edge) {
            this.edges.delete(id);
            this.changed();
        }
        return edge || null;
    }

    setEdgeWeight(id, weight) {
        const edge = this.edges.get(id);
        if (edge) {
            edge.weight = NeuralNetwork.asWeight(weight);
            this.weightsVersion += 1;
        }
    }

    edgeBetween(fromId, toId) {
        return Array.from(this.edges.values())
            .find(edge => edge.from === fromId && edge.to === toId) || null;
    }

    // private - is there a path from one node to another?
    reaches(startId, targetId) {
        const outgoing = new Map(),
            seen = new Set([startId]),
            stack = [startId];

        this.edges.forEach(edge => {
            if (!outgoing.has(edge.from)) {
                outgoing.set(edge.from, []);
            }
            outgoing.get(edge.from).push(edge.to);
        });
        while (stack.length) {
            const id = stack.pop();
            if (id === targetId) {
                return true;
            }
            (outgoing.get(id) || []).forEach(next => {
                if (!seen.has(next)) {
                    seen.add(next);
                    stack.push(next);
                }
            });
        }
        return false;
    }

    // 1-based place of an edge in the weight order (0 for a fixed edge,
    // which is not in it)
    edgePosition(id) {
        return this.trainedEdges().findIndex(edge => edge.id === id) + 1;
    }

    trainedEdges() {
        return Array.from(this.edges.values()).filter(edge => !edge.fixed);
    }

    // fix the weight of an edge (it is not trained), or train it again
    setEdgeFixed(id, fixed) {
        const edge = this.edges.get(id);
        if (edge && edge.fixed !== !!fixed) {
            edge.fixed = !!fixed;
            edge.grad = 0;
            this.changed();
            this.weightsVersion += 1;
        }
    }

    // weights inside nodes /////////////////////////////////////////////

    // The weights of the given name and shape of a node, made (with random
    // values) if the node has none of that name yet or they have another
    // shape.
    declareNodeWeights(nodeId, name, shape) {
        const node = this.nodes.get(nodeId);
        let weights = node.weights.get(name);

        if (!weights || !weights.hasShape(shape)) {
            const values = [];
            for (let i = NNNodeWeights.sizeOf(shape); i > 0; i -= 1) {
                values.push(NeuralNetwork.randomWeight());
            }
            weights = new NNNodeWeights(name, shape, values);
            node.weights.set(name, weights);
            this.changed();
            this.weightsVersion += 1;
        }
        return weights;
    }

    // forget the weights of a node which are not among the given names
    keepNodeWeights(nodeId, names) {
        const node = this.nodes.get(nodeId);

        if (!node) {
            return;
        }
        Array.from(node.weights.keys()).forEach(name => {
            if (!names.has(name)) {
                node.weights.delete(name);
                this.changed();
                this.weightsVersion += 1;
            }
        });
    }

    // 1-based place of the first of the given node weights in the weight
    // order
    nodeWeightsPosition(nodeId, name) {
        let position = this.trainedEdges().length + 1;

        for (const node of this.nodes.values()) {
            for (const weights of node.weights.values()) {
                if (node.id === nodeId && weights.name === name) {
                    return position;
                }
                position += weights.cells.length;
            }
        }
        return 0;
    }

    // weights and gradients ////////////////////////////////////////////
    //
    // The weight order: first the edges, in the order in which they were
    // made, then the weights inside the nodes (node by node, name by name,
    // row by row). Fixed edges are left out.

    // private - everything with a "weight" and a "grad", in weight order
    parameters() {
        const parameters = this.trainedEdges();
        this.nodes.forEach(node => parameters.push(...node.weightCells()));
        return parameters;
    }

    weights() {
        return this.parameters().map(parameter => parameter.weight);
    }

    gradients() {
        return this.parameters().map(parameter => parameter.grad);
    }

    setWeights(weights) {
        const parameters = this.parameters();

        if (weights.length !== parameters.length) {
            throw new Error(nnMessage(
                'Network "%1" has %2 weight%3 but got %4',
                this.name,
                parameters.length,
                parameters.length === 1 ? '' : 's',
                weights.length
            ));
        }
        const values = weights.map(NeuralNetwork.asWeight);
        parameters.forEach((parameter, i) => {
            parameter.weight = values[i];
        });
        this.weightsVersion += 1;
    }

    randomizeWeights() {
        this.parameters().forEach(parameter => {
            parameter.weight = NeuralNetwork.randomWeight();
        });
        this.weightsVersion += 1;
    }

    resetGradients() {
        this.parameters().forEach(parameter => {
            parameter.grad = 0;
        });
    }

    static randomWeight() {
        return Math.random() * 2 - 1;  // uniform in [-1, 1]
    }

    // private - weights are always stored as plain numbers
    static asWeight(value) {
        const weight = value instanceof GradValue ? value.data : +value;
        if (value === '' || value === null || typeof value === 'boolean' ||
                isNaN(weight)) {
            throw new Error(nnMessage('A weight must be a number'));
        }
        return weight;
    }

    // evaluation ///////////////////////////////////////////////////////

    // private - the evaluation order and each node's incoming edges (in
    // weight order), cached until the next edit
    plan() {
        if (this.cache) {
            return this.cache;
        }
        const incoming = new Map(),
            outgoing = new Map(),
            pending = new Map(),
            order = [],
            ready = [];

        this.nodes.forEach(node => {
            incoming.set(node.id, []);
            outgoing.set(node.id, []);
        });
        this.edges.forEach(edge => {
            incoming.get(edge.to).push(edge);
            outgoing.get(edge.from).push(edge);
        });
        this.nodes.forEach(node => {
            pending.set(node.id, incoming.get(node.id).length);
            if (pending.get(node.id) === 0) {
                ready.push(node);
            }
        });
        for (let i = 0; i < ready.length; i += 1) {
            order.push(ready[i]);
            outgoing.get(ready[i].id).forEach(edge => {
                pending.set(edge.to, pending.get(edge.to) - 1);
                if (pending.get(edge.to) === 0) {
                    ready.push(this.nodes.get(edge.to));
                }
            });
        }
        this.cache = {order, incoming};
        return this.cache;
    }

    topologicalOrder() {
        return this.plan().order;
    }

    // A forward pass visits the nodes in topological order and computes
    // each node's output exactly once. Custom nodes run block scripts, so
    // the pass can be suspended: beginForward() checks the inputs,
    // continueForward() computes nodes until it reaches a custom node,
    // which it returns along with its weighted inputs (or null when done),
    // and resolveForward() supplies that node's output.

    beginForward(inputs) {
        const inputNodes = this.inputNodes();

        if (this.outputNodes().length === 0) {
            throw new Error(
                nnMessage('Network "%1" has no output node', this.name)
            );
        }
        if (inputs.length !== inputNodes.length) {
            throw new Error(nnMessage(
                'Network "%1" has %2 input node%3 but got %4 input%5',
                this.name,
                inputNodes.length,
                inputNodes.length === 1 ? '' : 's',
                inputs.length,
                inputs.length === 1 ? '' : 's'
            ));
        }
        const values = inputs.map((value, i) => {
            if (!NeuralNetwork.isValue(value)) {
                throw new Error(nnMessage(
                    'Input %1 is not a number or a list of numbers',
                    i + 1
                ));
            }
            // one network's tracked output can feed another network
            return NeuralNetwork.asValue(value);
        });

        return {
            inputs: values,
            order: this.plan().order,
            incoming: this.plan().incoming,
            i: 0,
            values: new Map(),  // nodeId -> output
            pending: null,  // the weighted inputs of a suspended custom node
            declared: null  // the names of the node weights it has asked for
        };
    }

    continueForward(state) {
        while (state.i < state.order.length) {
            const node = state.order[state.i],
                // a number times a list is every item times the number
                weighted = state.incoming.get(node.id).map(edge =>
                    NNAutograd.scale(
                        edge.fixed ? edge.weight : NNAutograd.leaf(edge),
                        state.values.get(edge.from)
                    )
                );

            if (node.type === 'custom') {
                state.pending = weighted;
                state.declared = new Set();
                return node;
            }
            state.values.set(node.id, this.builtInOutput(node, weighted, state));
            state.i += 1;
        }
        return null;
    }

    resolveForward(state, value) {
        const node = state.order[state.i];

        if (!NeuralNetwork.isValue(value)) {
            throw new Error(nnMessage(
                'Node "%1" reported %2, expected a number or a list of numbers',
                node.label(),
                NeuralNetwork.describe(value)
            ));
        }
        state.values.set(node.id, NeuralNetwork.asValue(value));
        // a node keeps the weights which its script has just asked for
        this.keepNodeWeights(node.id, state.declared);
        state.pending = null;
        state.declared = null;
        state.i += 1;
    }

    // The (tracked) weights of the given name inside the custom node which
    // the forward pass is busy with: one number without a shape, else a
    // flat array of them, row by row.
    forwardNodeWeights(state, name, shape) {
        const node = state.order[state.i],
            weights = this.declareNodeWeights(node.id, name, shape);

        state.declared.add(name);
        return weights.cells.map(cell => NNAutograd.leaf(cell));
    }

    // the output nodes' values, in index order
    forwardResult(state) {
        return this.outputNodes().map(node => state.values.get(node.id));
    }

    // private
    builtInOutput(node, weighted, state) {
        switch (node.type) {
        case 'input':
            return state.inputs[node.index - 1];
        case 'output':
            return NNAutograd.sum(weighted);
        default:
            return NNNode.BUILT_INS[node.type](weighted);
        }
    }

    // Run a whole forward pass in JS. Custom nodes are computed by the
    // given function (node, weightedInputs, nodeWeights) -> output, where
    // nodeWeights(name, shape) answers the node's own weights.
    forward(inputs, evaluateCustomNode) {
        const state = this.beginForward(inputs);
        let node = this.continueForward(state);

        while (node) {
            if (!evaluateCustomNode) {
                throw new Error(nnMessage(
                    'Node "%1" needs a script to run',
                    node.label()
                ));
            }
            this.resolveForward(state, evaluateCustomNode(
                node,
                state.pending,
                (name, shape) => this.forwardNodeWeights(state, name, shape || [])
            ));
            node = this.continueForward(state);
        }
        return this.forwardResult(state);
    }

    static isNumeric(value) {
        if (value instanceof GradValue) {
            return true;
        }
        if (typeof value === 'number') {
            return !isNaN(value);
        }
        return typeof value === 'string' && value.trim() !== '' &&
            !isNaN(+value);
    }

    // a number, or a list (of lists...) of numbers?
    static isValue(value) {
        if (value instanceof List) {
            return value.itemsArray().every(NeuralNetwork.isValue);
        }
        return NeuralNetwork.isNumeric(value);
    }

    // private - the same value with numbers for numeric text
    static asValue(value) {
        if (value instanceof List) {
            return value.map(NeuralNetwork.asValue);
        }
        return value instanceof GradValue ? value : +value;
    }

    // private - for error messages
    static describe(value) {
        if (value === null || value === undefined || value === '') {
            return nnMessage('nothing');
        }
        if (typeof List !== 'undefined' && value instanceof List) {
            return nnMessage('a list with more than numbers in it');
        }
        if (typeof value === 'boolean') {
            return nnMessage('a Boolean');
        }
        if (typeof value === 'string' || typeof value === 'number') {
            return nnMessage('text');
        }
        return nnMessage('something else');
    }
}

// All of a project's networks and custom node types. Both are global to
// the project (like global custom blocks), not owned by a sprite.
// how far each node of a stack is from the one behind it: straight down,
// and further than a port is high, so that every node's ports can be seen
// and clicked
NeuralNetwork.STACK_OFFSET = {x: 0, y: 16};

class NNWorkspace {
    constructor() {
        this.networks = [];
        this.definitions = [];
        this.version = 0;  // bumped when networks or node types change
        this.addNetwork();
    }

    // networks /////////////////////////////////////////////////////////

    getNetwork(name) {
        return this.networks.find(network => network.name === name) || null;
    }

    networkNames() {
        return this.networks.map(network => network.name);
    }

    addNetwork(name) {
        const network = new NeuralNetwork(
            this.uniqueName(
                name || 'Neural Network ' + (this.networks.length + 1),
                this.networkNames()
            )
        );
        this.networks.push(network);
        this.version += 1;
        return network;
    }

    renameNetwork(network, name) {
        name = (name || '').trim();
        if (!name) {
            throw new Error(nnMessage('A network needs a name'));
        }
        if (name !== network.name) {
            network.name = this.uniqueName(name, this.networkNames());
            network.changed();
            this.version += 1;
        }
    }

    // a project always keeps at least one network
    removeNetwork(network) {
        const index = this.networks.indexOf(network);
        if (index > -1) {
            this.networks.splice(index, 1);
            if (this.networks.length === 0) {
                this.addNetwork();
            }
            this.version += 1;
        }
    }

    // gradients always describe the most recent backward call
    resetGradients() {
        this.networks.forEach(network => network.resetGradients());
    }

    // edits as plain data //////////////////////////////////////////////
    //
    // What an action does to me is a list of operations, each an array:
    //
    //   ['patch', networkName, patch]         see NeuralNetwork.applyPatch
    //   ['addNetwork', index, snapshot]
    //   ['removeNetwork', name]
    //   ['renameNetwork', name, newName]
    //   ['addDefinition', index, xml]         a custom node type
    //   ['removeDefinition', name]
    //   ['renameDefinition', name, newName]
    //
    // The host turns the XML of a node type into an NNNodeDefinition with
    // host.loadDefinition(xml), and is told of removed ones with
    // host.unloadDefinition(definition). As with patches, an operation
    // which does not fit is skipped.
    applyOps(ops, host) {
        const definitionNamed = name => this.getDefinition(name);

        ops.forEach(([kind, ...args]) => {
            let network, definition;

            switch (kind) {
            case 'patch':
                network = this.getNetwork(args[0]);
                if (network) {
                    network.applyPatch(args[1], definitionNamed);
                }
                break;
            case 'addNetwork':
                if (!this.getNetwork(args[1].name)) {
                    this.networks.splice(
                        args[0],
                        0,
                        NeuralNetwork.fromSnapshot(args[1], definitionNamed)
                    );
                }
                break;
            case 'removeNetwork':
                network = this.getNetwork(args[0]);
                if (network) {
                    this.networks.splice(this.networks.indexOf(network), 1);
                }
                break;
            case 'renameNetwork':
                network = this.getNetwork(args[0]);
                if (network && !this.getNetwork(args[1])) {
                    network.name = args[1];
                    network.changed();
                }
                break;
            case 'addDefinition':
                definition = host.loadDefinition(args[1]);
                if (definition && !this.getDefinition(definition.name)) {
                    this.definitions.splice(args[0], 0, definition);
                }
                break;
            case 'removeDefinition':
                definition = this.getDefinition(args[0]);
                if (definition && !this.networks.some(
                    each => each.usesDefinition(definition)
                )) {
                    this.definitions
                        .splice(this.definitions.indexOf(definition), 1);
                    host.unloadDefinition(definition);
                }
                break;
            case 'renameDefinition':
                definition = this.getDefinition(args[0]);
                if (definition && !this.getDefinition(args[1])) {
                    definition.name = args[1];
                    definition.definition.spec =
                        NNNodeDefinition.specFor(definition.name);
                    definition.definition.cachedTranslation = null;
                    this.networks.forEach(each => each.changed());
                }
                break;
            }
        });
        if (this.networks.length === 0) {  // there is always one
            this.addNetwork();
        }
        this.version += 1;
    }

    // custom node types ////////////////////////////////////////////////

    getDefinition(name) {
        return this.definitions
            .find(definition => definition.name === name) || null;
    }

    definitionNames() {
        return this.definitions.map(definition => definition.name);
    }

    addDefinition(definition) {
        definition.name = this.uniqueName(
            definition.name,
            this.definitionNames().concat(this.builtInNames())
        );
        definition.definition.spec = NNNodeDefinition.specFor(definition.name);
        this.definitions.push(definition);
        this.version += 1;
        return definition;
    }

    renameDefinition(definition, name) {
        name = (name || '').trim();
        const problem = NNNodeDefinition.invalidName(name);
        if (problem) {
            throw new Error(problem);
        }
        if (name !== definition.name) {
            definition.name = this.uniqueName(
                name,
                this.definitionNames().concat(this.builtInNames())
            );
            definition.definition.spec =
                NNNodeDefinition.specFor(definition.name);
            definition.definition.cachedTranslation = null;
            this.networks.forEach(network => network.changed());
            this.version += 1;
        }
    }

    // refused while any node uses the type
    removeDefinition(definition) {
        if (this.networks.some(network => network.usesDefinition(definition))) {
            throw new Error(nnMessage(
                'Cannot delete "%1" while a node is using it',
                definition.name
            ));
        }
        const index = this.definitions.indexOf(definition);
        if (index > -1) {
            this.definitions.splice(index, 1);
            this.version += 1;
        }
    }

    builtInNames() {
        return Object.keys(NNNode.TYPES).map(type => NNNode.TYPES[type].name);
    }

    // private
    uniqueName(name, taken) {
        let unique = name,
            count = 1;
        while (taken.includes(unique)) {
            count += 1;
            unique = name + ' (' + count + ')';
        }
        return unique;
    }

    // true for a fresh project: nothing worth saving
    isPristine() {
        return this.definitions.length === 0 &&
            this.networks.length === 1 &&
            this.networks[0].isEmpty() &&
            this.networks[0].name === 'Neural Network 1';
    }
}
